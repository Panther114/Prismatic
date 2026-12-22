/** Filter mathematics shared by playback, the response graph and the tests. */

export type EqFilter = {type: "peaking" | "lowshelf" | "highshelf"; freq: number; gain: number; q: number};

/** Centre frequencies of the analyzer's third-octave loudness bands (25 Hz – 20 kHz). */
export const BAND_FREQUENCIES = Array.from({length: 30}, (_, index) => 1000 * 2 ** ((index - 16) / 3));

/**
 * Share of the perceived loudness per band for tracks that are not analyzed
 * yet: the average of a mixed pop, orchestral and electronic library.
 */
export const TYPICAL_BANDS = [
  0.001, 0.003, 0.008, 0.018, 0.034, 0.05, 0.056, 0.055, 0.052, 0.052, 0.054, 0.056, 0.057, 0.056, 0.053,
  0.05, 0.047, 0.045, 0.044, 0.042, 0.038, 0.032, 0.026, 0.021, 0.016, 0.012, 0.009, 0.006, 0.003, 0.001,
];

/** Gain in dB of one BiquadFilterNode as defined by the Web Audio specification (shelf slope 1). */
export function filterResponse(filter: EqFilter, frequency: number, sampleRate = 48_000): number {
  if (!filter.gain) return 0;
  const a = 10 ** (filter.gain / 40);
  const w0 = 2 * Math.PI * Math.min(filter.freq, sampleRate / 2) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  let b: number[];
  let d: number[];
  if (filter.type === "peaking") {
    const alpha = sin / (2 * filter.q);
    b = [1 + alpha * a, -2 * cos, 1 - alpha * a];
    d = [1 + alpha / a, -2 * cos, 1 - alpha / a];
  } else {
    const slope = 2 * Math.sqrt(a) * (sin / 2) * Math.SQRT2;
    const sign = filter.type === "lowshelf" ? 1 : -1;
    b = [
      a * (a + 1 - sign * (a - 1) * cos + slope),
      sign * 2 * a * (a - 1 - sign * (a + 1) * cos),
      a * (a + 1 - sign * (a - 1) * cos - slope),
    ];
    d = [
      a + 1 + sign * (a - 1) * cos + slope,
      -sign * 2 * (a - 1 + sign * (a + 1) * cos),
      a + 1 + sign * (a - 1) * cos - slope,
    ];
  }
  const w = 2 * Math.PI * Math.min(frequency, sampleRate / 2) / sampleRate;
  const power = (c: number[]) =>
    (c[0] + c[1] * Math.cos(w) + c[2] * Math.cos(2 * w)) ** 2 + (c[1] * Math.sin(w) + c[2] * Math.sin(2 * w)) ** 2;
  return 10 * Math.log10(power(b) / power(d));
}

/** Combined gain in dB of a filter chain. */
export function chainResponse(filters: readonly EqFilter[], frequency: number, sampleRate = 48_000): number {
  return filters.reduce((sum, filter) => sum + filterResponse(filter, frequency, sampleRate), 0);
}

/** Predicted change in perceived loudness (LU) when a track passes through the filters. */
export function loudnessChange(filters: readonly EqFilter[], bands?: readonly number[] | null, sampleRate = 48_000): number {
  if (!filters.length) return 0;
  const shares = bands?.length === BAND_FREQUENCIES.length ? bands : TYPICAL_BANDS;
  let before = 0;
  let after = 0;
  shares.forEach((share, index) => {
    before += share;
    after += share * 10 ** (chainResponse(filters, BAND_FREQUENCIES[index], sampleRate) / 10);
  });
  return before > 0 ? 10 * Math.log10(after / before) : 0;
}

const FILTER_TYPES: Record<string, EqFilter["type"]> = {
  PK: "peaking", PEQ: "peaking",
  LS: "lowshelf", LSC: "lowshelf", LSQ: "lowshelf",
  HS: "highshelf", HSC: "highshelf", HSQ: "highshelf",
};

const MAX_IMPORTED_FILTERS = 32;

/** Read an AutoEQ / Equalizer APO "ParametricEQ.txt" file. The preamp line is not needed: levels are matched per track. */
export function parseParametricEq(text: string): EqFilter[] {
  const filters: EqFilter[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*Filter\s*\d*\s*:\s*ON\s+([A-Z]+)\s+(?:[\d.]+\s*dB\s+)?Fc\s+([\d.,]+)\s*Hz\s+Gain\s+([-+]?[\d.]+)\s*dB(?:\s+(?:Q|BW Oct)\s+([\d.]+))?/i.exec(line);
    if (!match) continue;
    const type = FILTER_TYPES[match[1].toUpperCase()];
    const freq = Number(match[2].replace(",", ""));
    const gain = Number(match[3]);
    const q = match[4] ? Number(match[4]) : 0.7;
    if (!type || !(freq >= 10 && freq <= 24_000) || !(Math.abs(gain) <= 30) || !(q > 0 && q <= 30)) continue;
    filters.push({type, freq, gain, q});
    if (filters.length === MAX_IMPORTED_FILTERS) break;
  }
  if (!filters.length) {
    throw new Error("No parametric filters found. Choose a ParametricEQ.txt file from AutoEQ or Equalizer APO.");
  }
  return filters;
}

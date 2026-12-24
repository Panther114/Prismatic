/** Shared spectrum layout for the live stage and exported videos. */
export const SPECTRUM_BINS = 96;
const LOWEST_HZ = 30;
const HIGHEST_HZ = 16_000;
const FLOOR_DB = -84;
const CEILING_DB = -18;
/** Music falls by roughly this much per octave; the tilt keeps treble visible. */
const TILT_DB_PER_OCTAVE = 2.5;

/** Band edges at equal musical intervals, so bass notes get as much room as treble. */
export const bandEdge = (index: number) => LOWEST_HZ * (HIGHEST_HZ / LOWEST_HZ) ** (index / SPECTRUM_BINS);

/** Reduce FFT levels (dB per bin) to 0–1 per band. */
export function toBands(levels: Float32Array, binHz: number, out: Float32Array): Float32Array {
  for (let band = 0; band < SPECTRUM_BINS; band += 1) {
    const from = bandEdge(band) / binHz;
    const to = bandEdge(band + 1) / binHz;
    let level: number;
    if (to - from < 1.5) {
      // Narrower than the FFT resolution: read between the two nearest bins.
      const centre = Math.min(levels.length - 2, (from + to) / 2);
      const low = Math.floor(centre);
      level = levels[low] + (levels[low + 1] - levels[low]) * (centre - low);
    } else {
      level = -Infinity;
      const end = Math.min(levels.length - 1, Math.floor(to));
      for (let bin = Math.ceil(from); bin <= end; bin += 1) level = Math.max(level, levels[bin]);
    }
    const tilted = level + TILT_DB_PER_OCTAVE * Math.log2(bandEdge(band + 0.5) / 1000);
    out[band] = Number.isFinite(tilted) ? Math.min(1, Math.max(0, (tilted - FLOOR_DB) / (CEILING_DB - FLOOR_DB))) : 0;
  }
  return out;
}

/** Quick rise and slow fall, independent of the frame rate. */
export function follow(current: Float32Array, target: Float32Array, seconds: number) {
  const rise = 1 - Math.exp(-seconds / 0.03);
  const fall = 1 - Math.exp(-seconds / 0.16);
  for (let i = 0; i < current.length; i += 1) {
    // Never below zero: later steps raise the value to a fractional power.
    current[i] = Math.max(0, current[i] + (target[i] - current[i]) * (target[i] > current[i] ? rise : fall));
  }
}

export function mean(values: Float32Array, start: number, end: number) {
  let total = 0;
  for (let i = start; i < end; i += 1) total += values[i];
  return total / (end - start);
}

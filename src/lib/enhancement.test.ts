import {readFileSync} from "node:fs";
import {describe, expect, it} from "vitest";
import {BAND_FREQUENCIES, chainResponse, filterResponse, loudnessChange, parseParametricEq} from "./equalizer";
import {activeHeadphones, allFilters, DEFAULT_ENHANCER, filterGroups, normalizeEnhancer} from "./enhancerSettings";
import {firstOrderLowpass} from "./audioEnhance";
import {gainToVolume, matchingGain, referenceLoudness, volumeCompensation, volumeToGain} from "./loudness";
import {normalize} from "./playerPrefs";
import {presetForDevice} from "./headphonePresets";
import {centeredCrop, clampCrop} from "../components/CropEditor";
import type {Track} from "../types";

const RATE = 48_000;

type Limiter = {process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean; port: {onmessage: ((event: unknown) => void) | null}};

function createLimiter(): Limiter {
  let Registered: (new (options: unknown) => Limiter) | null = null;
  class Processor {
    port = {onmessage: null, postMessage: () => undefined};
  }
  const source = readFileSync("public/limiter-worklet.js", "utf8");
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", source)(
    Processor, (_name: string, type: typeof Registered) => {Registered = type;}, RATE,
  );
  return new Registered!({processorOptions: {ceilingDb: -1}});
}

function limit(limiter: Limiter, signal: Float32Array): Float32Array {
  const out = new Float32Array(signal.length);
  for (let start = 0; start + 128 <= signal.length; start += 128) {
    const block = signal.subarray(start, start + 128);
    const target = [new Float32Array(128), new Float32Array(128)];
    limiter.process([[block, block]], [target]);
    out.set(target[0], start);
  }
  return out;
}

/** Highest level including the values between samples, by 16-times band-limited interpolation. */
function truePeak(signal: Float32Array) {
  let peak = 0;
  for (let i = 40; i < signal.length - 40; i += 1) {
    if (Math.abs(signal[i]) < 0.6) continue;
    for (let step = 0; step < 16; step += 1) {
      let sum = 0;
      for (let tap = -24; tap <= 24; tap += 1) {
        const x = step / 16 - tap;
        const window = 0.5 + 0.5 * Math.cos(Math.PI * x / 25);
        sum += signal[i + tap] * (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * window;
      }
      peak = Math.max(peak, Math.abs(sum));
    }
  }
  return peak;
}

const ceiling = 10 ** (-1 / 20);

describe("limiter", () => {
  it("only delays audio below the ceiling", () => {
    const signal = Float32Array.from({length: 9600}, (_, i) => 0.5 * Math.sin(2 * Math.PI * 440 * i / RATE));
    const out = limit(createLimiter(), signal);
    const delay = Math.round(RATE * 0.005) + 6;
    for (let i = delay; i < 9500; i += 1) expect(out[i]).toBeCloseTo(signal[i - delay], 6);
  });

  it("keeps sudden peaks, including those between samples, under the ceiling", () => {
    // A quarter-rate sine at 45° hides 3 dB between its samples.
    const signal = Float32Array.from({length: 19_200}, (_, i) => {
      const burst = i > 6000 && i < 9000 ? 2.4 : 0.3;
      return burst * Math.sin(Math.PI / 2 * i + Math.PI / 4);
    });
    const out = limit(createLimiter(), signal);
    expect(out.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0)).toBeLessThanOrEqual(ceiling);
    expect(20 * Math.log10(truePeak(out))).toBeLessThanOrEqual(-0.7);
  });

  it("holds the ceiling for loud random material and recovers afterwards", () => {
    let state = 1;
    const signal = Float32Array.from({length: 48_000}, (_, i) => {
      state = (state * 48271) % 2147483647;
      return (i < 24_000 ? 3 : 0.2) * (state / 2147483647 * 2 - 1);
    });
    const out = limit(createLimiter(), signal);
    expect(out.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0)).toBeLessThanOrEqual(ceiling + 1e-6);
    const delay = Math.round(RATE * 0.005) + 6;
    expect(out[47_000] / signal[47_000 - delay]).toBeGreaterThan(0.9);
  });

  it("passes audio unchanged while the enhancer is off", () => {
    const limiter = createLimiter();
    limiter.port.onmessage?.({data: {enabled: false}});
    const signal = new Float32Array(2560).fill(1);
    expect(limit(limiter, signal)[2000]).toBe(1);
  });
});

describe("equalizer", () => {
  it("reaches the requested gain at the filter frequencies", () => {
    expect(filterResponse({type: "peaking", freq: 1000, gain: 6, q: 1}, 1000)).toBeCloseTo(6, 3);
    expect(filterResponse({type: "lowshelf", freq: 100, gain: -4, q: 0.7}, 10)).toBeCloseTo(-4, 1);
    expect(filterResponse({type: "highshelf", freq: 5000, gain: 5, q: 0.7}, 20_000)).toBeCloseTo(5, 1);
    expect(filterResponse({type: "highshelf", freq: 5000, gain: 5, q: 0.7}, 100)).toBeCloseTo(0, 1);
  });

  it("predicts loudness from the spectrum of the track", () => {
    const bass = BAND_FREQUENCIES.map((frequency) => (frequency < 100 ? 1 : 0));
    const treble = BAND_FREQUENCIES.map((frequency) => (frequency > 5000 ? 1 : 0));
    const shelf = [{type: "lowshelf" as const, freq: 300, gain: 6, q: 0.7}];
    expect(loudnessChange(shelf, bass)).toBeGreaterThan(5);
    expect(loudnessChange(shelf, treble)).toBeCloseTo(0, 1);
    expect(loudnessChange([], bass)).toBe(0);
  });

  it("imports AutoEQ parametric files", () => {
    const text = "Preamp: -6.2 dB\nFilter 1: ON LSC Fc 105 Hz Gain -3.2 dB Q 0.70\nFilter 2: ON PK Fc 2448 Hz Gain 6.9 dB Q 2.46\nFilter 3: OFF PK Fc 100 Hz Gain 1 dB Q 1\nFilter 4: ON HSC Fc 10000 Hz Gain 4.9 dB Q 0.70";
    expect(parseParametricEq(text)).toEqual([
      {type: "lowshelf", freq: 105, gain: -3.2, q: 0.7},
      {type: "peaking", freq: 2448, gain: 6.9, q: 2.46},
      {type: "highshelf", freq: 10_000, gain: 4.9, q: 0.7},
    ]);
    expect(() => parseParametricEq("GraphicEQ: 20 -1; 30 -2")).toThrow(/ParametricEQ/);
  });
});

describe("headphone correction", () => {
  it("follows the playback device, whatever language Windows uses", () => {
    expect(presetForDevice("耳机 (WH-1000XM5)")?.id).toBe("sony-wh-1000xm5");
    expect(presetForDevice("Headphones (WF-1000XM5 Stereo)")?.id).toBe("sony-wf-1000xm5");
    expect(presetForDevice("Speakers (Realtek(R) Audio)")).toBeUndefined();
    expect(activeHeadphones(DEFAULT_ENHANCER, null)).toBeUndefined();
    expect(activeHeadphones({...DEFAULT_ENHANCER, headphones: "ath-m50x"}, "Speakers")?.id).toBe("ath-m50x");
  });

  it("does not leave the WH-1000XM5 thin with the default settings", () => {
    const filters = allFilters(filterGroups(DEFAULT_ENHANCER, "WH-1000XM5"));
    const relative = (frequency: number) => chainResponse(filters, frequency) - chainResponse(filters, 1000);
    // Low bass stays, the upper-bass bloom is reduced and presence is restored.
    expect(relative(45)).toBeGreaterThan(-2);
    expect(relative(170)).toBeLessThan(-4);
    expect(relative(2400)).toBeGreaterThan(1.5);
    expect(relative(12_000)).toBeGreaterThan(-1.5);
  });

  it("scales with the correction strength", () => {
    const at = (correction: number) =>
      chainResponse(filterGroups({...DEFAULT_ENHANCER, correction}, "WH-1000XM5").correction, 173);
    expect(at(0)).toBe(0);
    expect(at(0.5)).toBeCloseTo(at(1) / 2, 0);
  });
});

describe("crossfeed", () => {
  it("uses a unity-gain low-pass that is 3 dB down at the cut-off", () => {
    const {feedforward: b, feedback: a} = firstOrderLowpass(700, RATE);
    const at = (frequency: number) => {
      const w = 2 * Math.PI * frequency / RATE;
      const size = (c: number[]) => Math.hypot(c[0] + c[1] * Math.cos(w), c[1] * Math.sin(w));
      return 20 * Math.log10(size(b) / size(a));
    };
    expect(at(1)).toBeCloseTo(0, 3);
    expect(at(700)).toBeCloseTo(-3.01, 1);
  });
});

describe("loudness matching", () => {
  const track = (loudness: number) => ({quality: {loudness}} as Track);

  it("follows the library instead of a fixed broadcast level", () => {
    expect(referenceLoudness([-20, -10, -9, -8.5, -5].map(track))).toBe(-9);
    expect(referenceLoudness([-24, -23, -22, -21, -20].map(track))).toBe(-16);
    expect(referenceLoudness([track(-20)])).toBe(-10);
  });

  it("cuts loud tracks fully and raises quiet ones within their headroom", () => {
    expect(matchingGain({loudness: -6, peakDb: 0}, -9.6)).toBeCloseTo(-3.6, 5);
    expect(matchingGain({loudness: -12, peakDb: -1}, -9.6)).toBeCloseTo(2.4, 5);
    expect(matchingGain({loudness: -22, peakDb: -7}, -9.6)).toBeCloseTo(9, 5);
    expect(matchingGain({loudness: -22, peakDb: 3}, -9.6)).toBe(0);
    expect(matchingGain(null, -9.6)).toBe(0);
  });

  it("adds bass only when the volume is low", () => {
    expect(volumeCompensation(1)).toEqual({bass: 0, treble: 0});
    expect(volumeCompensation(0.1).bass).toBeCloseTo(4.2, 1);
    expect(volumeCompensation(0.0001).bass).toBe(9);
    expect(volumeCompensation(0)).toEqual({bass: 0, treble: 0});
  });

  it("uses a volume curve that can be inverted", () => {
    expect(volumeToGain(0.5)).toBeCloseTo(0.125, 6);
    expect(volumeToGain(gainToVolume(0.64))).toBeCloseTo(0.64, 6);
  });
});

describe("sound preferences", () => {
  it("keeps the loudness of a volume saved by an earlier version", () => {
    expect(volumeToGain(normalize({schemaVersion: 3, volume: 0.64}).volume)).toBeCloseTo(0.64, 6);
    expect(normalize({schemaVersion: 4, volume: 0.64}).volume).toBe(0.64);
  });

  it("repairs invalid enhancer settings", () => {
    expect(normalizeEnhancer(undefined)).toEqual(DEFAULT_ENHANCER);
    const value = normalizeEnhancer({enabled: false, headphones: "missing", correction: 4, equalizer: [40, null], character: "loud", custom: {filters: [{type: "x"}]}});
    expect(value).toMatchObject({enabled: false, headphones: "auto", correction: 1, character: "balanced", custom: null});
    expect(value.equalizer.slice(0, 2)).toEqual([12, 0]);
    expect(normalizeEnhancer({headphones: "custom"}).headphones).toBe("auto");
  });

  it("maps the pre-2.3 bitrate sort to the quality column", () => {
    expect(normalize({librarySort: "bitrate" as never}).librarySort).toBe("quality");
  });
});

describe("cover crop", () => {
  it("starts with the largest centred square", () => {
    expect(centeredCrop(1200, 800)).toEqual({size: 800, x: 200, y: 0});
  });

  it("keeps the crop inside the image and above the minimum size", () => {
    expect(clampCrop({x: -50, y: 900, size: 400}, 1000, 1000)).toEqual({x: 0, y: 600, size: 400});
    expect(clampCrop({x: 0, y: 0, size: 10}, 1000, 500).size).toBe(100);
    expect(clampCrop({x: 0, y: 0, size: 5000}, 1000, 500).size).toBe(500);
  });
});

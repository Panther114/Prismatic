/** Offline decoding and spectrum analysis for video export. */
import {idbGetTrackAudio} from "./clientIdb";
import {follow, mean, SPECTRUM_BINS, toBands} from "./spectrum";

export type AnalysisFrame = {
  bins: Float32Array;
  bass: number;
  mid: number;
  treble: number;
  energy: number;
  peak: number;
};

export type DecodedAudio = {left: Float32Array; right: Float32Array; length: number};

export const EXPORT_RATE = 48_000;
const FFT_SIZE = 4096;

/** Lets the window redraw. Unlike a timer this is not slowed down in the background. */
export const pause = () => new Promise<void>((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    resolve();
  };
  channel.port2.postMessage(null);
});

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Export cancelled", "AbortError");
}

/** Decode to 48 kHz stereo with the browser's band-limited resampler. */
export async function decodeStereo(mediaUrl: string, signal?: AbortSignal): Promise<DecodedAudio> {
  let data: ArrayBuffer;
  if (mediaUrl.startsWith("client-audio:")) {
    const stored = await idbGetTrackAudio(mediaUrl.slice("client-audio:".length));
    if (!stored) throw new Error("The song is no longer stored in this browser.");
    data = stored.audio;
  } else {
    const response = await fetch(mediaUrl, {signal});
    if (!response.ok) throw new Error(`The audio file could not be read (${response.status}).`);
    data = await response.arrayBuffer();
  }
  throwIfAborted(signal);
  let buffer = await new OfflineAudioContext(2, 1, EXPORT_RATE).decodeAudioData(data);
  if (buffer.numberOfChannels > 2) {
    const downmix = new OfflineAudioContext(2, buffer.length, EXPORT_RATE);
    const source = downmix.createBufferSource();
    source.buffer = buffer;
    source.connect(downmix.destination);
    source.start();
    buffer = await downmix.startRendering();
  }
  return {
    left: buffer.getChannelData(0),
    right: buffer.getChannelData(buffer.numberOfChannels > 1 ? 1 : 0),
    length: buffer.length,
  };
}

/** In-place radix-2 FFT with precomputed twiddle factors. */
export function createFft(size: number) {
  const cos = Float32Array.from({length: size / 2}, (_, i) => Math.cos(2 * Math.PI * i / size));
  const sin = Float32Array.from({length: size / 2}, (_, i) => -Math.sin(2 * Math.PI * i / size));
  return (re: Float32Array, im: Float32Array) => {
    for (let i = 1, j = 0; i < size; i += 1) {
      let bit = size >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let length = 2; length <= size; length *= 2) {
      const half = length / 2;
      const stride = size / length;
      for (let start = 0; start < size; start += length) {
        for (let k = 0; k < half; k += 1) {
          const a = start + k;
          const b = a + half;
          const wr = cos[k * stride];
          const wi = sin[k * stride];
          const vr = re[b] * wr - im[b] * wi;
          const vi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - vr;
          im[b] = im[a] - vi;
          re[a] += vr;
          im[a] += vi;
        }
      }
    }
  };
}

export async function analyzeFrames(
  audio: DecodedAudio,
  fps: number,
  totalFrames: number,
  onProgress?: (ratio: number) => void,
  signal?: AbortSignal,
): Promise<AnalysisFrame[]> {
  const fft = createFft(FFT_SIZE);
  const window = Float32Array.from({length: FFT_SIZE}, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / FFT_SIZE));
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const levels = new Float32Array(FFT_SIZE / 2);
  const target = new Float32Array(SPECTRUM_BINS);
  const current = new Float32Array(SPECTRUM_BINS);
  const raw: Float32Array[] = [];
  for (let frame = 0; frame < totalFrames; frame += 1) {
    if (frame % 60 === 0) {
      throwIfAborted(signal);
      onProgress?.(frame / totalFrames);
      await pause();
    }
    const start = Math.round(frame / fps * EXPORT_RATE) - FFT_SIZE / 2;
    for (let i = 0; i < FFT_SIZE; i += 1) {
      const at = start + i;
      re[i] = at >= 0 && at < audio.length ? (audio.left[at] + audio.right[at]) / 2 * window[i] : 0;
    }
    im.fill(0);
    fft(re, im);
    for (let i = 0; i < levels.length; i += 1) {
      levels[i] = 10 * Math.log10((re[i] * re[i] + im[i] * im[i]) / (FFT_SIZE * FFT_SIZE / 16) + 1e-12);
    }
    follow(current, toBands(levels, EXPORT_RATE / FFT_SIZE, target), 1 / fps);
    raw.push(current.slice());
  }

  // Scale every band to its own loud passages, so each track fills the picture.
  const ceilings = Float32Array.from({length: SPECTRUM_BINS}, (_, band) => {
    const values = Float32Array.from(raw, (bins) => bins[band]).sort();
    return Math.max(0.25, values[Math.min(values.length - 1, Math.floor(values.length * 0.985))]);
  });
  let previousEnergy = 0;
  return raw.map((values) => {
    const bins = values.map((value, band) => Math.min(1, (value / ceilings[band]) ** 1.6));
    const bass = mean(bins, 0, 20);
    const mid = mean(bins, 20, 57);
    const treble = mean(bins, 57, SPECTRUM_BINS);
    const energy = bass * 0.4 + mid * 0.38 + treble * 0.22;
    const peak = Math.min(1, Math.max(0, (energy - previousEnergy) * 5.2 + energy * 0.18));
    previousEnergy = previousEnergy * 0.72 + energy * 0.28;
    return {bins, bass, mid, treble, energy, peak};
  });
}

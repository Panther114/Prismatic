/**
 * Video export on the listener's own device: decode, draw and encode with
 * WebCodecs, usually many times faster than real time. Several tracks become
 * one continuous video.
 */

import {api} from "../api";
import {analyzeFrames, decodeStereo, EXPORT_RATE, pause, throwIfAborted} from "./clientAnalysis";
import {createRippleState, drawExportFrame, tickRipples} from "./exportDraw";
import {WebmMuxer, type ByteSink} from "./webmMuxer";

export type ExportOptions = {
  tracks: Array<{mediaUrl: string; title: string}>;
  width: number;
  height: number;
  fileName: string;
  fps?: number;
  audioBitrateKbps?: number;
  /** Progress 0–100 and what is being done. */
  onProgress?: (progress: number, stage: string) => void;
  signal?: AbortSignal;
};

/** Desktop exports have a file path; browser exports a download link. */
export type ExportResult = {fileName: string; path?: string; url?: string};

const KEYFRAME_SECONDS = 2;
const AUDIO_BLOCK = EXPORT_RATE / 50 * 5;

type Target = {sink: ByteSink; finish(): Promise<ExportResult>; discard(): Promise<void>};

function desktopTarget(exports: NonNullable<typeof api.exports>, fileName: string): Target {
  const session = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  let first = true;
  return {
    sink: {
      async write(bytes) {
        await exports.write(session, bytes, first ? {first: true} : {});
        first = false;
      },
      patch: (offset, bytes) => exports.write(session, bytes, {offset}),
    },
    async finish() {
      const path = await exports.finish(session, fileName);
      return {fileName: path.split(/[\\/]/).pop() || fileName, path};
    },
    async discard() {
      if (!first) await exports.discard(session);
    },
  };
}

function browserTarget(fileName: string): Target {
  const parts: Uint8Array[] = [];
  return {
    sink: {
      async write(bytes) {
        parts.push(bytes);
      },
      async patch(offset, bytes) {
        // Patched fields are part of the header, which is one block.
        parts[0].set(bytes, offset);
      },
    },
    async finish() {
      const url = URL.createObjectURL(new Blob(parts as BlobPart[], {type: "video/webm"}));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      anchor.click();
      return {fileName, url};
    },
    async discard() {
      parts.length = 0;
    },
  };
}

async function videoConfig(width: number, height: number, fps: number) {
  const pixels = width * height;
  const bitrate = pixels > 4_000_000 ? 24_000_000 : pixels > 1_500_000 ? 12_000_000 : 6_000_000;
  const level = pixels > 4_000_000 ? "51" : "41";
  const candidates = [
    {codec: `vp09.00.${level}.08`, mux: "V_VP9" as const},
    {codec: "vp8", mux: "V_VP8" as const},
  ];
  for (const {codec, mux} of candidates) {
    const config: VideoEncoderConfig = {codec, width, height, bitrate, framerate: fps, latencyMode: "quality"};
    const support = await VideoEncoder.isConfigSupported(config).catch(() => null);
    if (support?.supported) return {config, mux};
  }
  throw new Error("No supported video encoder was found on this device.");
}

async function room(encoder: VideoEncoder | AudioEncoder, limit: number) {
  while (encoder.state === "configured" && encoder.encodeQueueSize > limit) {
    await new Promise((resolve) => encoder.addEventListener("dequeue", resolve, {once: true}));
  }
}

export async function exportVideo(options: ExportOptions): Promise<ExportResult> {
  const {tracks, fps = 30, audioBitrateKbps = 256, onProgress, signal} = options;
  if (!tracks.length) throw new Error("There are no tracks to export.");
  if (typeof VideoEncoder === "undefined" || typeof AudioEncoder === "undefined") {
    throw new Error("Video export needs a current version of Chrome or Edge.");
  }
  const width = options.width & ~1;
  const height = options.height & ~1;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", {alpha: false});
  if (!context) throw new Error("The export canvas could not be created.");

  const {config, mux} = await videoConfig(width, height, fps);
  const target = api.exports ? desktopTarget(api.exports, options.fileName) : browserTarget(options.fileName);
  const muxer = new WebmMuxer(
    {width, height, frameRate: fps, videoCodec: mux, audio: {sampleRate: EXPORT_RATE, channels: 2}},
    target.sink,
  );
  let failure: unknown = null;
  const fail = (error: unknown) => {
    failure ??= error;
  };
  const video = new VideoEncoder({output: (chunk) => muxer.addVideo(chunk), error: fail});
  const audio = new AudioEncoder({
    output: (chunk, metadata) => muxer.addAudio(chunk, metadata?.decoderConfig?.description),
    error: fail,
  });
  const check = () => {
    throwIfAborted(signal);
    if (failure) throw failure instanceof Error ? failure : new Error(String(failure));
  };

  try {
    video.configure(config);
    audio.configure({
      codec: "opus", sampleRate: EXPORT_RATE, numberOfChannels: 2, bitrate: Math.min(320, Math.max(96, audioBitrateKbps)) * 1000,
    });
    let frame = 0;
    let samples = 0;
    for (let index = 0; index < tracks.length; index += 1) {
      const track = tracks[index];
      const report = (ratio: number, stage: string) => onProgress?.(
        Math.min(99, Math.round((index + ratio) / tracks.length * 100)),
        tracks.length > 1 ? `Track ${index + 1} of ${tracks.length}: ${stage}` : stage,
      );
      report(0, "Decoding audio");
      const decoded = await decodeStereo(track.mediaUrl, signal);
      check();
      const firstFrame = frame;
      const lastFrame = Math.max(frame + 1, Math.round((samples + decoded.length) / EXPORT_RATE * fps));
      const total = lastFrame - firstFrame;
      const frames = await analyzeFrames(decoded, fps, total, (ratio) => report(0.02 + ratio * 0.13, "Analyzing the spectrum"), signal);
      const ripples = createRippleState();
      let encoded = 0;
      for (; frame < lastFrame; frame += 1) {
        const local = frame - firstFrame;
        // Audio and picture advance together, so the file interleaves closely.
        const needed = local === total - 1
          ? decoded.length
          : Math.min(decoded.length, Math.ceil((local + 1) / fps * EXPORT_RATE));
        while (encoded < needed) {
          const count = Math.min(AUDIO_BLOCK, decoded.length - encoded);
          const planes = new Float32Array(count * 2);
          planes.set(decoded.left.subarray(encoded, encoded + count));
          planes.set(decoded.right.subarray(encoded, encoded + count), count);
          const block = new AudioData({
            format: "f32-planar",
            sampleRate: EXPORT_RATE,
            numberOfChannels: 2,
            numberOfFrames: count,
            timestamp: Math.round((samples + encoded) / EXPORT_RATE * 1e6),
            data: planes,
          });
          audio.encode(block);
          block.close();
          encoded += count;
        }
        const data = frames[local];
        const now = local / fps * 1000;
        tickRipples(ripples, data, now);
        drawExportFrame(context, width, height, data, now, ripples.ripples);
        const picture = new VideoFrame(canvas, {
          timestamp: Math.round(frame / fps * 1e6),
          duration: Math.round(1e6 / fps),
        });
        video.encode(picture, {keyFrame: frame % (fps * KEYFRAME_SECONDS) === 0});
        picture.close();
        await room(video, 6);
        await room(audio, 32);
        if (local % 10 === 0) {
          check();
          await muxer.drain();
          report(0.15 + local / total * 0.85, `Rendering frame ${local} of ${total}`);
          await pause();
        }
      }
      samples += decoded.length;
    }
    onProgress?.(99, "Saving the video");
    await Promise.all([video.flush(), audio.flush()]);
    check();
    await muxer.finalize();
    const result = await target.finish();
    onProgress?.(100, "Export complete");
    return result;
  } catch (cause) {
    await target.discard().catch(() => undefined);
    throw cause;
  } finally {
    if (video.state !== "closed") video.close();
    if (audio.state !== "closed") audio.close();
  }
}

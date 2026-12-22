/**
 * WebM writer for WebCodecs output (VP8/VP9 and Opus). Blocks of both tracks
 * are interleaved by time and written as they arrive, so a long export does
 * not stay in memory. Duration, segment size and the seek index are filled in
 * at the end.
 */

export type ByteSink = {
  write(bytes: Uint8Array): Promise<void>;
  /** Overwrite bytes that were written earlier. */
  patch(offset: number, bytes: Uint8Array): Promise<void>;
};

export type WebmOptions = {
  width: number;
  height: number;
  frameRate: number;
  videoCodec: "V_VP9" | "V_VP8";
  /** Absent for a silent video. */
  audio?: {sampleRate: number; channels: number};
};

type Block = {track: 1 | 2; timeMs: number; data: Uint8Array; key: boolean};
type Chunk = {timestamp: number; duration?: number | null; byteLength: number; copyTo(target: Uint8Array): void; type?: string};

const CLUSTER_LIMIT_MS = 5000;
const WRITE_SIZE = 4 << 20;

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const idBytes = (id: number) => {
  const bytes: number[] = [];
  for (let rest = id; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return Uint8Array.from(bytes);
};

/** EBML size in eight bytes. */
function size8(value: number): Uint8Array {
  const out = new Uint8Array(8);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x01000000 + Math.floor(value / 2 ** 32));
  view.setUint32(4, value % 2 ** 32);
  return out;
}

function vint(value: number): Uint8Array {
  if (value < 0x7f) return Uint8Array.of(0x80 | value);
  if (value < 0x3fff) return Uint8Array.of(0x40 | (value >> 8), value & 0xff);
  if (value < 0x1fffff) return Uint8Array.of(0x20 | (value >> 16), (value >> 8) & 0xff, value & 0xff);
  if (value < 0x0fffffff) return Uint8Array.of(0x10 | (value >> 24), (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff);
  return size8(value);
}

const element = (id: number, ...children: Uint8Array[]) => {
  const data = concat(children);
  return concat([idBytes(id), vint(data.length), data]);
};
const uint = (id: number, value: number, bytes = 0) => {
  const data: number[] = [];
  for (let rest = value; rest > 0; rest = Math.floor(rest / 256)) data.unshift(rest % 256);
  while (data.length < Math.max(1, bytes)) data.unshift(0);
  return element(id, Uint8Array.from(data));
};
const float = (id: number, value: number) => {
  const data = new Uint8Array(8);
  new DataView(data.buffer).setFloat64(0, value);
  return element(id, data);
};
const text = (id: number, value: string) => element(id, new TextEncoder().encode(value));

function defaultOpusHead(channels: number, sampleRate: number): Uint8Array {
  const head = new Uint8Array(19);
  head.set(new TextEncoder().encode("OpusHead"));
  const view = new DataView(head.buffer);
  view.setUint8(8, 1);
  view.setUint8(9, channels);
  view.setUint16(10, 312, true);
  view.setUint32(12, sampleRate, true);
  return head;
}

export class WebmMuxer {
  private readonly queues: [Block[], Block[]] = [[], []];
  private ended = false;
  private opusHead: Uint8Array | null = null;
  private pending: Uint8Array[] = [];
  private pendingSize = 0;
  /** Bytes produced so far, including those not handed to the sink yet. */
  private position = 0;
  private started = false;
  private segmentStart = 0;
  private durationAt = 0;
  private cuesSeekAt = 0;
  private cluster: {timeMs: number; blocks: Uint8Array[]} | null = null;
  private cues: Array<{timeMs: number; position: number}> = [];
  private endMs = 0;

  constructor(private readonly options: WebmOptions, private readonly sink: ByteSink) {}

  addVideo(chunk: Chunk) {
    this.add(1, chunk, chunk.type === "key");
  }

  addAudio(chunk: Chunk, description?: AllowSharedBufferSource) {
    if (description && !this.opusHead) {
      const view = ArrayBuffer.isView(description)
        ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
        : new Uint8Array(description);
      this.opusHead = view.slice();
    }
    this.add(2, chunk, true);
  }

  private add(track: 1 | 2, chunk: Chunk, key: boolean) {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    const timeMs = Math.max(0, Math.round(chunk.timestamp / 1000));
    this.endMs = Math.max(this.endMs, (chunk.timestamp + (chunk.duration ?? 0)) / 1000);
    this.queues[track - 1].push({track, timeMs, data, key});
    this.interleave();
  }

  /** Emit blocks in time order as soon as no earlier block can follow. */
  private interleave() {
    const [video, audio] = this.queues;
    const single = this.ended || !this.options.audio;
    while (single ? video.length || audio.length : video.length && audio.length) {
      const next = !audio.length || (video.length && video[0].timeMs <= audio[0].timeMs) ? video.shift()! : audio.shift()!;
      this.emit(next);
    }
  }

  private push(bytes: Uint8Array) {
    this.pending.push(bytes);
    this.pendingSize += bytes.length;
    this.position += bytes.length;
  }

  private emit(block: Block) {
    if (!this.started) this.writeHeader();
    const open = this.cluster;
    if (!open || (block.track === 1 && block.key) || block.timeMs - open.timeMs > CLUSTER_LIMIT_MS) {
      this.closeCluster();
      this.cluster = {timeMs: block.timeMs, blocks: []};
      if (block.track === 1 && block.key) this.cues.push({timeMs: block.timeMs, position: this.position - this.segmentStart});
    }
    const relative = Math.max(0, block.timeMs - this.cluster!.timeMs);
    this.cluster!.blocks.push(element(
      0xa3,
      Uint8Array.of(0x80 | block.track, relative >> 8, relative & 0xff, block.key ? 0x80 : 0),
      block.data,
    ));
  }

  private closeCluster() {
    if (!this.cluster) return;
    this.push(element(0x1f43b675, uint(0xe7, this.cluster.timeMs), ...this.cluster.blocks));
    this.cluster = null;
  }

  private writeHeader() {
    this.started = true;
    const {width, height, frameRate, videoCodec, audio} = this.options;
    this.push(element(
      0x1a45dfa3,
      uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8),
      text(0x4282, "webm"), uint(0x4287, 4), uint(0x4285, 2),
    ));
    this.push(concat([idBytes(0x18538067), Uint8Array.of(0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff)]));
    this.segmentStart = this.position;

    const info = element(
      0x1549a966,
      uint(0x2ad7b1, 1_000_000), text(0x4d80, "Prismatic"), text(0x5741, "Prismatic"), float(0x4489, 0),
    );
    const tracks = [element(
      0xae,
      uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 1), text(0x86, videoCodec), uint(0x9c, 0),
      uint(0x23e383, Math.round(1e9 / frameRate)),
      element(0xe0, uint(0xb0, width), uint(0xba, height)),
    )];
    if (audio) {
      const head = this.opusHead ?? defaultOpusHead(audio.channels, audio.sampleRate);
      const preSkip = head[10] | (head[11] << 8);
      tracks.push(element(
        0xae,
        uint(0xd7, 2), uint(0x73c5, 2), uint(0x83, 2), text(0x86, "A_OPUS"), uint(0x9c, 0),
        uint(0x56aa, Math.round(preSkip / 48_000 * 1e9)), uint(0x56bb, 80_000_000),
        element(0xe1, float(0xb5, audio.sampleRate), uint(0x9f, audio.channels)),
        element(0x63a2, head),
      ));
    }
    const seek = (id: number, position: number) =>
      element(0x4dbb, element(0x53ab, idBytes(id)), uint(0x53ac, position, 8));
    const seekHead = (infoAt: number, tracksAt: number) =>
      element(0x114d9b74, seek(0x1549a966, infoAt), seek(0x1654ae6b, tracksAt), seek(0x1c53bb6b, 0));
    const headSize = seekHead(0, 0).length;
    const start = this.position;
    this.push(seekHead(headSize, headSize + info.length));
    this.cuesSeekAt = start + headSize - 8;
    this.push(info);
    this.durationAt = this.position - 8;
    this.push(element(0x1654ae6b, ...tracks));
  }

  /** Hand finished data to the sink; call it regularly while encoding. */
  async drain(force = false) {
    if (!this.pendingSize || (!force && this.pendingSize < WRITE_SIZE)) return;
    const bytes = concat(this.pending);
    this.pending = [];
    this.pendingSize = 0;
    await this.sink.write(bytes);
  }

  async finalize() {
    this.ended = true;
    this.interleave();
    this.closeCluster();
    if (!this.started) throw new Error("The video contains no frames.");
    const cuesAt = this.position - this.segmentStart;
    this.push(element(0x1c53bb6b, ...this.cues.map(({timeMs, position}) =>
      element(0xbb, uint(0xb3, timeMs), element(0xb7, uint(0xf7, 1), uint(0xf1, position))))));
    await this.drain(true);
    const eight = (write: (view: DataView) => void) => {
      const bytes = new Uint8Array(8);
      write(new DataView(bytes.buffer));
      return bytes;
    };
    await this.sink.patch(this.segmentStart - 8, size8(this.position - this.segmentStart));
    await this.sink.patch(this.cuesSeekAt, eight((view) => {
      view.setUint32(0, Math.floor(cuesAt / 2 ** 32));
      view.setUint32(4, cuesAt % 2 ** 32);
    }));
    await this.sink.patch(this.durationAt, eight((view) => view.setFloat64(0, this.endMs)));
  }
}

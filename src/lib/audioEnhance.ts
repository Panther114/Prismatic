import {loudnessChange, type EqFilter} from "./equalizer";
import {allFilters, filterGroups, type EnhancerSettings} from "./enhancerSettings";
import {CEILING_DB, dbToGain, matchingGain, volumeShelves} from "./loudness";
import type {TrackQuality} from "../types";

/** Ramp time constant for gain and filter changes: inaudible, yet click-free. */
const RAMP = 0.02;
/** Fade between the processed and the original signal. */
const SWITCH = 0.012;
/** Level change while a song plays: slow enough to go unnoticed. */
const GLIDE = 0.8;

const CROSSFEED_CUTOFF = 700;
/** Share of the low-frequency side signal moved to the opposite ear. */
const CROSSFEED_AMOUNT = 0.3;

/** First-order bilinear low-pass coefficients for an IIRFilterNode. */
export function firstOrderLowpass(cutoff: number, sampleRate: number) {
  const k = Math.tan(Math.PI * cutoff / sampleRate);
  const norm = 1 / (1 + k);
  return {feedforward: [k * norm, k * norm], feedback: [1, (k - 1) * norm]};
}

type Branch = {input: AudioNode; gain: GainNode; filters: BiquadFilterNode[]; nodes: AudioNode[]; shape: string};

const branchShape = (filters: EqFilter[], crossfeed: boolean) =>
  `${filters.map((filter) => filter.type).join()}|${crossfeed}`;

/**
 * Playback processing between the media element and the speakers:
 *
 *   input ─┬─ matched gain ─ filters ─ volume shelves ─ [crossfeed] ─┬─ limiter ─ output
 *          └─ original at the same loudness ─────────────────────────┘
 *
 * Loudness matching uses one constant gain per track, and the loudness change
 * caused by the filters is predicted from the track's own spectrum and
 * removed. Switching between the two paths therefore compares tone, not level.
 */
export class EnhancementChain {
  readonly input: GainNode;
  readonly output: GainNode;
  /** Gain reduction of the limiter in dB, ten times per second while it changes. */
  onReduction: ((db: number) => void) | null = null;

  private readonly original: GainNode;
  private readonly mix: GainNode;
  private readonly bass: BiquadFilterNode;
  private readonly treble: BiquadFilterNode;
  private limiter: AudioWorkletNode | null = null;
  private branch: Branch | null = null;
  private settings: EnhancerSettings | null = null;
  private deviceName: string | null = null;
  private filters: EqFilter[] = [];
  private quality: TrackQuality | null = null;
  private reference = 0;
  private volume = 1;
  private comparing = false;

  constructor(private readonly context: BaseAudioContext) {
    const stereo = (node: AudioNode) => {
      node.channelCount = 2;
      node.channelCountMode = "explicit";
    };
    this.input = context.createGain();
    stereo(this.input);
    this.original = context.createGain();
    this.mix = context.createGain();
    this.output = context.createGain();
    [this.bass, this.treble] = volumeShelves(1).map(({type, freq}) => {
      const node = context.createBiquadFilter();
      node.type = type;
      node.frequency.value = freq;
      return node;
    });
    this.bass.connect(this.treble);
    this.input.connect(this.original);
    this.original.connect(this.mix);
    this.mix.connect(this.output);
  }

  /** Insert the look-ahead limiter. Playback works without it until the module is loaded. */
  async loadLimiter(url: string): Promise<void> {
    await this.context.audioWorklet.addModule(url);
    const limiter = new AudioWorkletNode(this.context, "prismatic-limiter", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: "explicit",
      processorOptions: {ceilingDb: CEILING_DB},
    });
    limiter.port.onmessage = (event: MessageEvent<{reduction?: number}>) => {
      if (typeof event.data?.reduction === "number") this.onReduction?.(event.data.reduction);
    };
    this.limiter = limiter;
    this.mix.disconnect();
    this.mix.connect(limiter);
    limiter.connect(this.output);
    this.applyLevels();
  }

  configure(settings: EnhancerSettings, deviceName: string | null) {
    this.settings = settings;
    this.deviceName = deviceName;
    this.filters = allFilters(filterGroups(settings, this.deviceName));
    if (settings.enabled) {
      const shape = branchShape(this.filters, settings.crossfeed);
      if (this.branch?.shape !== shape) this.replaceBranch(shape, settings.crossfeed);
      else this.branch.filters.forEach((node, index) => this.tune(node, this.filters[index]));
    }
    this.applyLevels();
  }

  /**
   * Loudness of the current track and of the library as a whole. `glide`
   * changes the level gradually, for a measurement that arrives mid-song.
   */
  setTrack(quality: TrackQuality | null, reference: number, glide = false) {
    this.quality = quality;
    this.reference = reference;
    this.applyLevels(glide ? GLIDE : SWITCH);
  }

  /** Slider position; the media element applies the level before the chain. */
  setVolume(position: number) {
    this.volume = position;
    this.applyLevels();
  }

  /** Play the original at the loudness of the processed signal. */
  setComparing(comparing: boolean) {
    this.comparing = comparing;
    this.applyLevels();
  }

  private ramp(param: AudioParam, value: number, constant = RAMP) {
    const now = this.context.currentTime;
    param.cancelScheduledValues(now);
    param.setTargetAtTime(value, now, constant);
  }

  private tune(node: BiquadFilterNode, filter: EqFilter) {
    this.ramp(node.frequency, Math.min(filter.freq, this.context.sampleRate / 2));
    this.ramp(node.gain, filter.gain);
    this.ramp(node.Q, filter.q);
  }

  private applyLevels(constant = SWITCH) {
    const settings = this.settings;
    if (!settings) return;
    const matched = settings.enabled && settings.matchLoudness ? matchingGain(this.quality, this.reference) : 0;
    const processed = settings.enabled && !this.comparing && this.branch;
    const shelves = volumeShelves(settings.adaptToVolume ? this.volume : 1);
    // The shelves add a little loudness; the original gets the same amount while comparing.
    const added = settings.enabled && this.comparing
      ? loudnessChange(shelves, this.quality?.bands, this.context.sampleRate)
      : 0;
    this.ramp(this.original.gain, processed ? 0 : dbToGain(matched + added), constant);
    if (this.branch) {
      const change = loudnessChange(this.filters, this.quality?.bands, this.context.sampleRate);
      this.ramp(this.branch.gain.gain, processed ? dbToGain(matched - change) : 0, constant);
    }
    this.ramp(this.bass.gain, shelves[0].gain);
    this.ramp(this.treble.gain, shelves[1].gain);
    this.limiter?.port.postMessage({enabled: settings.enabled});
  }

  /** Build a new filter path and fade the old one out, so edits never click. */
  private replaceBranch(shape: string, crossfeed: boolean) {
    const previous = this.branch;
    const gain = this.context.createGain();
    gain.gain.value = 0;
    this.input.connect(gain);
    const nodes: AudioNode[] = [gain];
    let tail: AudioNode = gain;
    const filters = this.filters.map((filter) => {
      const node = this.context.createBiquadFilter();
      node.type = filter.type;
      node.frequency.value = Math.min(filter.freq, this.context.sampleRate / 2);
      node.gain.value = filter.gain;
      node.Q.value = filter.q;
      tail.connect(node);
      tail = node;
      nodes.push(node);
      return node;
    });
    if (crossfeed) tail = this.buildCrossfeed(tail, nodes);
    tail.connect(this.bass);
    this.treble.connect(this.mix);
    this.branch = {input: gain, gain, filters, nodes, shape};
    if (previous) {
      this.ramp(previous.gain.gain, 0, SWITCH);
      globalThis.setTimeout(() => {
        this.input.disconnect(previous.input);
        for (const node of previous.nodes) node.disconnect();
      }, 200);
    }
  }

  /**
   * Each ear hears part of the opposite channel below 700 Hz, as it would from
   * loudspeakers. Only the difference between the channels is changed, so the
   * centre of the mix keeps its exact tone:
   *
   *   left' = left − a·LP(left − right),  right' = right + a·LP(left − right)
   */
  private buildCrossfeed(tail: AudioNode, nodes: AudioNode[]): AudioNode {
    const context = this.context;
    const add = <T extends AudioNode>(node: T): T => {
      nodes.push(node);
      return node;
    };
    const gain = (value: number) => {
      const node = add(context.createGain());
      node.gain.value = value;
      return node;
    };
    const split = add(context.createChannelSplitter(2));
    const merge = add(context.createChannelMerger(2));
    tail.connect(split);
    split.connect(merge, 0, 0);
    split.connect(merge, 1, 1);
    const coefficients = firstOrderLowpass(CROSSFEED_CUTOFF, context.sampleRate);
    const side = add(context.createIIRFilter(coefficients.feedforward, coefficients.feedback));
    const invert = gain(-1);
    split.connect(side, 0);
    split.connect(invert, 1);
    invert.connect(side);
    side.connect(gain(-CROSSFEED_AMOUNT)).connect(merge, 0, 0);
    side.connect(gain(CROSSFEED_AMOUNT)).connect(merge, 0, 1);
    return merge;
  }
}

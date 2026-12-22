/**
 * Look-ahead true-peak limiter.
 *
 * The signal is delayed by a few milliseconds while the detector reads ahead,
 * so the gain is already down when a peak arrives. The gain curve is a
 * minimum-hold, a smooth release and a moving average; the average has exactly
 * the length of the look-ahead, which is what keeps every peak under the
 * ceiling without a hard clip. Peaks between samples are estimated by
 * four-times interpolation. Below the ceiling the audio is only delayed.
 */
const TAPS = 12;
const PHASES = 4;

/** Windowed-sinc coefficients for the three positions between two samples. */
function interpolators() {
  const phases = [];
  for (let phase = 1; phase < PHASES; phase += 1) {
    const taps = new Float32Array(TAPS);
    let sum = 0;
    for (let tap = 0; tap < TAPS; tap += 1) {
      const x = tap - (TAPS / 2 - 1) - phase / PHASES;
      const sinc = Math.sin(Math.PI * x) / (Math.PI * x);
      const window = 0.5 + 0.5 * Math.cos(Math.PI * x / (TAPS / 2));
      taps[tap] = sinc * window;
      sum += taps[tap];
    }
    for (let tap = 0; tap < TAPS; tap += 1) taps[tap] /= sum;
    phases.push(taps);
  }
  return phases;
}

class LimiterProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const {ceilingDb = -1, attackMs = 5, releaseMs = 140} = options.processorOptions || {};
    this.ceiling = 10 ** (ceilingDb / 20);
    this.release = 1 - Math.exp(-1 / (sampleRate * releaseMs / 1000));
    this.average = Math.max(8, Math.round(sampleRate * attackMs / 1000));
    this.delay = this.average + TAPS / 2;
    this.hold = this.average + TAPS / 2;
    this.phases = interpolators();
    this.enabled = true;

    this.size = 1;
    while (this.size < this.delay + TAPS + 1) this.size *= 2;
    this.mask = this.size - 1;
    this.lines = [new Float32Array(this.size), new Float32Array(this.size)];
    this.write = 0;

    // Monotonic queue for the running minimum of the required gain.
    this.queueGain = new Float64Array(this.hold + 1);
    this.queueTime = new Float64Array(this.hold + 1);
    this.head = 0;
    this.length = 0;
    this.time = 0;

    this.current = 1;
    this.box = new Float64Array(this.average).fill(1);
    this.boxIndex = 0;
    this.boxSum = this.average;

    this.lowest = 1;
    this.reported = 0;
    this.sinceReport = 0;
    this.port.onmessage = (event) => {
      if (typeof event.data?.enabled === "boolean") this.enabled = event.data.enabled;
    };
  }

  /** Highest level around the newest samples whose neighbours are all known. */
  peak() {
    const {mask, phases, write} = this;
    const oldest = write - TAPS + 1;
    let highest = 0;
    for (const line of this.lines) {
      const level = Math.abs(line[(oldest + TAPS / 2 - 1) & mask]);
      if (level > highest) highest = level;
      for (const taps of phases) {
        let sum = 0;
        for (let tap = 0; tap < TAPS; tap += 1) sum += taps[tap] * line[(oldest + tap) & mask];
        const between = Math.abs(sum);
        if (between > highest) highest = between;
      }
    }
    return highest;
  }

  minimum(gain) {
    const capacity = this.queueGain.length;
    while (this.length > 0) {
      const last = (this.head + this.length - 1) % capacity;
      if (this.queueGain[last] < gain) break;
      this.length -= 1;
    }
    const slot = (this.head + this.length) % capacity;
    this.queueGain[slot] = gain;
    this.queueTime[slot] = this.time;
    this.length += 1;
    if (this.queueTime[this.head] <= this.time - this.hold) {
      this.head = (this.head + 1) % capacity;
      this.length -= 1;
    }
    this.time += 1;
    return this.queueGain[this.head];
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    const frames = output[0].length;
    const left = input[0];
    const right = input[1] || left;
    const [lineLeft, lineRight] = this.lines;
    for (let i = 0; i < frames; i += 1) {
      lineLeft[this.write & this.mask] = left ? left[i] : 0;
      lineRight[this.write & this.mask] = right ? right[i] : 0;

      const peak = this.peak();
      const wanted = this.enabled && peak > this.ceiling ? this.ceiling / peak : 1;
      const held = this.minimum(wanted);
      if (held < this.current) this.current = held;
      else this.current += (held - this.current) * this.release;

      this.boxSum += this.current - this.box[this.boxIndex];
      this.box[this.boxIndex] = this.current;
      this.boxIndex = (this.boxIndex + 1) % this.average;
      const gain = Math.min(1, this.boxSum / this.average);
      if (gain < this.lowest) this.lowest = gain;

      const read = (this.write - this.delay) & this.mask;
      output[0][i] = lineLeft[read] * gain;
      if (output[1]) output[1][i] = lineRight[read] * gain;
      this.write += 1;
    }

    this.sinceReport += frames;
    if (this.sinceReport >= sampleRate / 10) {
      const reduction = -20 * Math.log10(this.lowest);
      if (Math.abs(reduction - this.reported) >= 0.05) {
        this.reported = reduction;
        this.port.postMessage({reduction});
      }
      this.lowest = 1;
      this.sinceReport = 0;
    }
    return true;
  }
}

registerProcessor("prismatic-limiter", LimiterProcessor);

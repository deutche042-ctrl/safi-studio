/*
 * AudioWorklet transport only: copies frames into the input ring and reads the
 * output ring. No DSP, no allocation in process(), no locks.
 */
const IDX_IN_WRITE = 0;
const IDX_IN_READ = 1;
const IDX_OUT_WRITE = 2;
const IDX_OUT_READ = 3;
const IDX_RUNNING = 4;
const IDX_OVERFLOW = 5;
const IDX_FAULT = 6;
const IDX_UNDERRUN = 8;

class SafiRingProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = options.processorOptions ?? {};
    this.inF32 = new Float32Array(opts.inSab);
    this.outF32 = new Float32Array(opts.outSab);
    this.idx = new Int32Array(opts.idxSab);
    this.channels = opts.channels ?? 2;
    this.capacity = opts.capacity ?? 32768;
    this.mask = this.capacity - 1;
    this.last = new Float32Array(this.channels);
    this.underruns = 0;
    this.faulted = false;
    this.midSum = 0;
    this.sideSum = 0;
    this.inSum = 0;
    this.peak = 0;
    this.meterCount = 0;
  }

  accumulateMeters(input, output, frames) {
    const left = output[0];
    const right = output.length > 1 ? output[1] : output[0];
    let midSum = 0;
    let sideSum = 0;
    let peak = 0;
    for (let i = 0; i < frames; ++i) {
      const l = left[i];
      const r = right[i];
      const mid = 0.5 * (l + r);
      const side = 0.5 * (l - r);
      midSum += mid * mid;
      sideSum += side * side;
      const magnitude = Math.max(Math.abs(l), Math.abs(r));
      if (magnitude > peak) {
        peak = magnitude;
      }
    }
    this.midSum += midSum;
    this.sideSum += sideSum;
    if (peak > this.peak) {
      this.peak = peak;
    }

    const inLeft = input && input.length > 0 ? input[0] : null;
    const inRight = input && input.length > 1 ? input[1] : inLeft;
    if (inLeft) {
      let inSum = 0;
      for (let i = 0; i < frames; ++i) {
        const mid = 0.5 * (inLeft[i] + inRight[i]);
        inSum += mid * mid;
      }
      this.inSum += inSum;
    }

    this.meterCount += frames;
    if (this.meterCount >= 48000) {
      const count = this.meterCount;
      this.port.postMessage({
        type: 'meters',
        midRms: Math.sqrt(this.midSum / count),
        sideRms: Math.sqrt(this.sideSum / count),
        inRms: Math.sqrt(this.inSum / count),
        peak: this.peak,
      });
      this.midSum = 0;
      this.sideSum = 0;
      this.inSum = 0;
      this.peak = 0;
      this.meterCount = 0;
    }
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) {
      return true;
    }
    const frames = output[0].length;
    const channels = this.channels;

    if (Atomics.load(this.idx, IDX_RUNNING) !== 1) {
      for (let c = 0; c < output.length; ++c) {
        output[c].fill(0);
      }
      return true;
    }

    const input = inputs[0];
    if (input && input.length > 0) {
      const write = Atomics.load(this.idx, IDX_IN_WRITE);
      const used = write - Atomics.load(this.idx, IDX_IN_READ);
      if (used <= this.capacity - frames) {
        const base = write & this.mask;
        for (let i = 0; i < frames; ++i) {
          const slot = ((base + i) & this.mask) * channels;
          for (let c = 0; c < channels; ++c) {
            const source = input[c] ?? input[0];
            this.inF32[slot + c] = source ? source[i] : 0;
          }
        }
        Atomics.store(this.idx, IDX_IN_WRITE, write + frames);
      } else {
        Atomics.add(this.idx, IDX_OVERFLOW, 1);
      }
    }

    const read = Atomics.load(this.idx, IDX_OUT_READ);
    const available = Atomics.load(this.idx, IDX_OUT_WRITE) - read;
    if (available >= frames) {
      const base = read & this.mask;
      for (let i = 0; i < frames; ++i) {
        const slot = ((base + i) & this.mask) * channels;
        for (let c = 0; c < channels; ++c) {
          const value = this.outF32[slot + c];
          output[c][i] = value;
          this.last[c] = value;
        }
      }
      Atomics.store(this.idx, IDX_OUT_READ, read + frames);
      this.underruns = 0;
    } else {
      /* Repeat/fade instead of hard zeros so an underrun cannot click. */
      for (let c = 0; c < channels; ++c) {
        this.last[c] *= 0.999;
        output[c].fill(this.last[c]);
      }
      this.underruns += 1;
      Atomics.add(this.idx, IDX_UNDERRUN, 1);
      if (this.underruns === 50 && !this.faulted) {
        this.faulted = true;
        Atomics.store(this.idx, IDX_FAULT, 1);
        this.port.postMessage({ type: 'fault', code: 'E_UNDERRUN' });
      }
    }

    this.accumulateMeters(input, output, frames);
    return true;
  }
}

registerProcessor('safi-ring', SafiRingProcessor);

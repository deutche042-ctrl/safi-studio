/*
 * DSP worker: owns the WASM engine and moves frames between the two SAB rings.
 * Blocking loop is intentional; the audio thread never waits on it.
 */
const IDX_IN_WRITE = 0;
const IDX_IN_READ = 1;
const IDX_OUT_WRITE = 2;
const IDX_OUT_READ = 3;
const IDX_RUNNING = 4;
const IDX_FAULT = 6;
const IDX_HEARTBEAT = 7;

const CAPACITY = 32768;
const MASK = CAPACITY - 1;
const BLOCK = 128;

let moduleRef = null;
let dsp = 0;
let inPtr = 0;
let outPtr = 0;
let inF32 = null;
let outF32 = null;
let idx = null;
let ctrl = null;
let channels = 2;
let inRead = 0;
let outWrite = 0;
let paramI32 = null;
let lastStrength = -1;
let lastProfile = -1;
let lastDucking = -1;
let lastMusicPreserve = -1;

const paramBits = new Float32Array(1);
const paramInts = new Int32Array(paramBits.buffer);

function readFloat(index) {
  paramInts[0] = Atomics.load(paramI32, index);
  return paramBits[0];
}

function publishFloat(index, value) {
  paramBits[0] = value;
  Atomics.store(paramI32, index, paramInts[0]);
}

function fault(code) {
  if (idx) {
    Atomics.store(idx, IDX_RUNNING, 0);
    Atomics.store(idx, IDX_FAULT, 1);
  }
  self.postMessage({ type: 'fault', code });
}

async function start(data) {
  channels = data.channels ?? 2;
  inF32 = new Float32Array(data.inSab);
  outF32 = new Float32Array(data.outSab);
  idx = new Int32Array(data.idxSab);
  ctrl = new Int32Array(data.ctrlSab);
  paramI32 = new Int32Array(data.paramSab);

  const factory = (await import('./engine/safi_dsp.mjs')).default;
  const module = await factory();
  if (module._safi_dsp_fft_selftest() !== 0) {
    throw Object.assign(new Error('engine selftest failed'), { code: 'E_ENGINE' });
  }

  dsp = module._safi_dsp_create(data.sampleRate ?? 48000, channels);
  if (!dsp) {
    throw Object.assign(new Error('engine create failed'), { code: 'E_ENGINE' });
  }
  module._safi_dsp_set_mode(dsp, 1);
  lastStrength = typeof data.strength === 'number' ? data.strength : 1.0;
  lastProfile = Number.isInteger(data.profile) ? data.profile : 0;
  lastDucking = typeof data.ducking === 'number' ? data.ducking : 1.0;
  module._safi_dsp_set_strength(dsp, lastStrength);
  module._safi_dsp_set_profile(dsp, lastProfile);
  module._safi_dsp_set_ducking(dsp, lastDucking);
  lastMusicPreserve =
      typeof data.musicPreserve === 'number' ? data.musicPreserve : 0.0;
  if (typeof module._safi_dsp_set_music_preserve === 'function') {
    module._safi_dsp_set_music_preserve(dsp, lastMusicPreserve);
  }

  inPtr = module._malloc(BLOCK * channels * 4);
  outPtr = module._malloc(BLOCK * channels * 4);
  if (!inPtr || !outPtr) {
    throw Object.assign(new Error('engine buffers failed'), { code: 'E_ENGINE' });
  }

  moduleRef = module;
  inRead = 0;
  outWrite = 0;
  Atomics.store(idx, IDX_IN_READ, 0);
  Atomics.store(idx, IDX_OUT_WRITE, 0);
  Atomics.store(idx, IDX_OUT_READ, 0);
  Atomics.store(idx, IDX_IN_WRITE, 0);
  Atomics.store(idx, IDX_FAULT, 0);
  Atomics.store(idx, IDX_RUNNING, 1);

  self.postMessage({ type: 'ready', sampleRate: data.sampleRate ?? 48000 });
  loop();
}

function loop() {
  const heap = moduleRef.HEAPF32;
  const inBase = inPtr >> 2;
  const outBase = outPtr >> 2;

  while (Atomics.load(idx, IDX_RUNNING) === 1) {
    const availableIn = Atomics.load(idx, IDX_IN_WRITE) - inRead;
    const usedOut = outWrite - Atomics.load(idx, IDX_OUT_READ);

    if (availableIn >= BLOCK && usedOut <= CAPACITY - BLOCK) {
      const baseIn = inRead & MASK;
      for (let i = 0; i < BLOCK; ++i) {
        const slot = ((baseIn + i) & MASK) * channels;
        for (let c = 0; c < channels; ++c) {
          heap[inBase + i * channels + c] = inF32[slot + c];
        }
      }

      const processed = moduleRef._safi_dsp_process(dsp, inPtr, outPtr, BLOCK);
      if (processed !== BLOCK) {
        fault('E_ENGINE');
        return;
      }

      const baseOut = outWrite & MASK;
      for (let i = 0; i < BLOCK; ++i) {
        const slot = ((baseOut + i) & MASK) * channels;
        for (let c = 0; c < channels; ++c) {
          outF32[slot + c] = heap[outBase + i * channels + c];
        }
      }

      inRead += BLOCK;
      outWrite += BLOCK;
      Atomics.store(idx, IDX_IN_READ, inRead);
      Atomics.store(idx, IDX_OUT_WRITE, outWrite);
      Atomics.add(idx, IDX_HEARTBEAT, 1);

      const strength = readFloat(0);
      if (strength !== lastStrength) {
        moduleRef._safi_dsp_set_strength(dsp, strength);
        lastStrength = strength;
      }
      const profile = Atomics.load(paramI32, 1);
      if (profile !== lastProfile) {
        moduleRef._safi_dsp_set_profile(dsp, profile);
        lastProfile = profile;
      }
      const ducking = readFloat(2);
      if (ducking !== lastDucking) {
        moduleRef._safi_dsp_set_ducking(dsp, ducking);
        lastDucking = ducking;
      }
      const musicPreserve = readFloat(3);
      if (musicPreserve !== lastMusicPreserve &&
          typeof moduleRef._safi_dsp_set_music_preserve === 'function') {
        moduleRef._safi_dsp_set_music_preserve(dsp, musicPreserve);
        lastMusicPreserve = musicPreserve;
      }

      publishFloat(4, moduleRef._safi_dsp_debug_presence(dsp));
      publishFloat(5, moduleRef._safi_dsp_debug_makeup(dsp));
      publishFloat(6, moduleRef._safi_dsp_debug_mask(dsp));
      publishFloat(7, moduleRef._safi_dsp_debug_duck(dsp));
      publishFloat(8, moduleRef._safi_dsp_debug_out_rms(dsp));
      if (typeof moduleRef._safi_dsp_debug_music === 'function') {
        publishFloat(9, moduleRef._safi_dsp_debug_music(dsp));
      }
    } else {
      Atomics.wait(ctrl, 0, 0, 3);
    }
  }

  self.postMessage({ type: 'stopped' });
}

self.onmessage = (event) => {
  const data = event.data;
  if (!data || typeof data.type !== 'string') {
    return;
  }
  if (data.type === 'start') {
    start(data).catch((error) => {
      fault(error?.code === 'E_ENGINE' ? 'E_ENGINE' : 'E_ENGINE');
    });
  }
};

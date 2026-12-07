/*
 * Real-time bridge: AudioWorklet <-> SharedArrayBuffer <-> DSP worker.
 * The worker owns the WASM engine; the worklet only moves frames.
 */
export const CAPACITY = 32768;
export const IDX = Object.freeze({
  IN_WRITE: 0,
  IN_READ: 1,
  OUT_WRITE: 2,
  OUT_READ: 3,
  RUNNING: 4,
  OVERFLOW: 5,
  FAULT: 6,
  HEARTBEAT: 7,
  UNDERRUN: 8,
});

export function sharedMemoryAvailable() {
  return typeof SharedArrayBuffer === 'function';
}

export function allocateSharedMemory(channels) {
  return {
    inSab: new SharedArrayBuffer(CAPACITY * channels * 4),
    outSab: new SharedArrayBuffer(CAPACITY * channels * 4),
    idxSab: new SharedArrayBuffer(12 * 4),
    ctrlSab: new SharedArrayBuffer(4),
    paramSab: new SharedArrayBuffer(48),
  };
}

export function clampPreserve(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return 0.0;
  }
  return number < 0 ? 0 : number > 1 ? 1 : number;
}

export function clamp01(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return 1.0;
  }
  return number < 0 ? 0 : number > 1 ? 1 : number;
}

export async function createPipeline({
  audioContext,
  source,
  channels = 2,
  sampleRate,
  strength = 1.0,
  profile = 0,
  ducking = 1.0,
  musicPreserve = 0.0,
  workerUrl = 'dsp-worker.js',
  workletUrl = 'worklets/ring-buffer-worklet.js',
  onFault = () => {},
}) {
  if (!sharedMemoryAvailable()) {
    throw Object.assign(new Error('SharedArrayBuffer unavailable'), {
      code: 'E_ENGINE',
    });
  }

  const shared = allocateSharedMemory(channels);
  const idx = new Int32Array(shared.idxSab);
  const ctrl = new Int32Array(shared.ctrlSab);
  const paramI32 = new Int32Array(shared.paramSab);
  const strengthBits = new Float32Array(1);
  const strengthInts = new Int32Array(strengthBits.buffer);

  function writeFloat(index, value) {
    strengthBits[0] = value;
    Atomics.store(paramI32, index, strengthInts[0]);
  }
  function readFloat(index) {
    strengthInts[0] = Atomics.load(paramI32, index);
    return strengthBits[0];
  }
  function writeStrength(value) {
    writeFloat(0, clamp01(value));
  }
  writeStrength(strength);
  Atomics.store(paramI32, 1, profile === 1 || profile === 2 ? profile : 0);
  writeFloat(2, ducking);
  writeFloat(3, clampPreserve(musicPreserve));

  const worker = new Worker(workerUrl, { type: 'module' });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Object.assign(new Error('DSP worker timeout'), { code: 'E_ENGINE' }));
    }, 4000);
    worker.onmessage = (event) => {
      const data = event.data ?? {};
      if (data.type === 'ready') {
        clearTimeout(timer);
        resolve();
      } else if (data.type === 'fault') {
        clearTimeout(timer);
        reject(Object.assign(new Error(data.code ?? 'E_ENGINE'), { code: data.code ?? 'E_ENGINE' }));
      }
    };
  });

  worker.postMessage({
    type: 'start',
    inSab: shared.inSab,
    outSab: shared.outSab,
    idxSab: shared.idxSab,
    ctrlSab: shared.ctrlSab,
    paramSab: shared.paramSab,
    channels,
    sampleRate: sampleRate ?? audioContext.sampleRate,
    strength: clamp01(strength),
    profile,
    ducking,
    musicPreserve: clampPreserve(musicPreserve),
  });

  try {
    await ready;
  } catch (error) {
    worker.terminate();
    throw error;
  }

  worker.onmessage = (event) => {
    if (event.data?.type === 'fault') {
      onFault(event.data.code ?? 'E_ENGINE');
    }
  };

  await audioContext.audioWorklet.addModule(workletUrl);
  const node = new AudioWorkletNode(audioContext, 'safi-ring', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [channels],
    channelCount: channels,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
    processorOptions: {
      inSab: shared.inSab,
      outSab: shared.outSab,
      idxSab: shared.idxSab,
      channels,
      capacity: CAPACITY,
    },
  });
  let lastMeters = null;
  node.port.onmessage = (event) => {
    const data = event.data ?? {};
    if (data.type === 'meters') {
      lastMeters = data;
    } else if (data.type === 'fault') {
      onFault(data.code);
    }
  };

  Atomics.store(idx, IDX.RUNNING, 1);
  source.connect(node);
  node.connect(audioContext.destination);

  let stopped = false;
  return {
    node,
    stop() {
      if (stopped) {
        return;
      }
      stopped = true;
      Atomics.store(idx, IDX.RUNNING, 0);
      Atomics.notify(ctrl, 0);
      try {
        source.disconnect(node);
      } catch {
        /* already disconnected */
      }
      try {
        node.disconnect();
      } catch {
        /* already disconnected */
      }
      worker.terminate();
    },
    stats() {
      return {
        overflow: Atomics.load(idx, IDX.OVERFLOW),
        fault: Atomics.load(idx, IDX.FAULT),
        underruns: Atomics.load(idx, IDX.UNDERRUN),
      };
    },
    heartbeat() {
      return Atomics.load(idx, IDX.HEARTBEAT);
    },
    meters() {
      return lastMeters;
    },
    debug() {
      return {
        presence: readFloat(4),
        makeup: readFloat(5),
        mask: readFloat(6),
        duck: readFloat(7),
        outRms: readFloat(8),
        music: readFloat(9),
      };
    },
    setStrength(value) {
      writeStrength(value);
      return clamp01(value);
    },
    setProfile(value) {
      const next = value === 1 || value === 2 ? value : 0;
      Atomics.store(paramI32, 1, next);
      return next;
    },
    setDucking(value) {
      const next = Number.isFinite(value) ? value : 1.0;
      writeFloat(2, next);
      return next;
    },
    setMusicPreserve(value) {
      const next = clampPreserve(value);
      writeFloat(3, next);
      return next;
    },
  };
}

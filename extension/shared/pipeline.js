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
});

export function sharedMemoryAvailable() {
  return typeof SharedArrayBuffer === 'function';
}

export function allocateSharedMemory(channels) {
  return {
    inSab: new SharedArrayBuffer(CAPACITY * channels * 4),
    outSab: new SharedArrayBuffer(CAPACITY * channels * 4),
    idxSab: new SharedArrayBuffer(8 * 4),
    ctrlSab: new SharedArrayBuffer(4),
  };
}

export async function createPipeline({
  audioContext,
  source,
  channels = 2,
  sampleRate,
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
    channels,
    sampleRate: sampleRate ?? audioContext.sampleRate,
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
  node.port.onmessage = (event) => {
    if (event.data?.type === 'fault') {
      onFault(event.data.code);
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
      };
    },
    heartbeat() {
      return Atomics.load(idx, IDX.HEARTBEAT);
    },
  };
}

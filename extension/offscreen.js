/*
 * Data plane: capture the tab stream and own the audio graph.
 * P3-1 boots the WASM engine and keeps a fail-open passthrough graph; the
 * Worker/SAB DSP path replaces the direct connection in P3-2.
 */
import { ERRORS, validateEnvelope } from './shared/protocol.js';

let audioContext = null;
let mediaStream = null;
let sourceNode = null;
let engine = null;
let engineReady = false;

async function initEngine() {
  try {
    const factory = (await import('./engine/safi_dsp.mjs')).default;
    const module = await factory();
    if (module._safi_dsp_fft_selftest() !== 0) {
      return null;
    }
    const dsp = module._safi_dsp_create(48000, 2);
    if (!dsp) {
      return null;
    }
    module._safi_dsp_set_mode(dsp, 1);
    module._safi_dsp_set_strength(dsp, 1.0);
    engineReady = true;
    return { module, dsp };
  } catch {
    engineReady = false;
    return null;
  }
}

const enginePromise = initEngine();

function teardown() {
  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch {
      /* already disconnected */
    }
    sourceNode = null;
  }
  if (mediaStream) {
    for (const track of mediaStream.getTracks()) {
      track.stop();
    }
    mediaStream = null;
  }
  if (audioContext) {
    void audioContext.close().catch(() => {});
    audioContext = null;
  }
}

async function start(payload) {
  const streamId = payload.streamId;
  if (typeof streamId !== 'string' || streamId.length === 0) {
    return { ok: false, code: ERRORS.E_SCHEMA };
  }

  engine = await enginePromise;
  if (!engine || !engineReady) {
    return { ok: false, code: ERRORS.E_ENGINE };
  }

  teardown();

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
      },
      video: false,
    });
  } catch {
    return { ok: false, code: ERRORS.E_CAPTURE };
  }

  try {
    audioContext = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    sourceNode = audioContext.createMediaStreamSource(mediaStream);
    sourceNode.connect(audioContext.destination);
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }
  } catch {
    teardown();
    return { ok: false, code: ERRORS.E_CAPTURE };
  }

  return {
    ok: true,
    mode: 'passthrough',
    engine: 'safi-dsp',
    sampleRate: audioContext.sampleRate,
  };
}

function stop() {
  teardown();
  return { ok: true, state: 'idle' };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id) {
    return false;
  }
  if (!message || message.target !== 'offscreen') {
    return false;
  }
  if (!validateEnvelope(message.envelope).ok) {
    sendResponse({ ok: false, code: ERRORS.E_SCHEMA });
    return false;
  }

  const payload = message.envelope.payload ?? {};
  if (payload.command === 'start') {
    start(payload)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, code: ERRORS.E_CAPTURE }));
    return true;
  }
  if (payload.command === 'stop') {
    sendResponse(stop());
    return false;
  }
  if (payload.command === 'ping') {
    sendResponse({
      ok: true,
      state: audioContext ? 'active' : 'idle',
      engineReady,
    });
    return false;
  }

  sendResponse({ ok: false, code: ERRORS.E_SCHEMA });
  return false;
});

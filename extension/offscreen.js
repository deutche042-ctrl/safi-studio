/*
 * Data plane: capture the tab stream and own the audio graph.
 * Source -> AudioWorklet ring -> DSP worker (WASM) -> destination.
 * Any pipeline fault falls back to source -> destination (fail-open).
 */
import { ERRORS, validateEnvelope } from './shared/protocol.js';
import { createPipeline } from './shared/pipeline.js';

let audioContext = null;
let mediaStream = null;
let sourceNode = null;
let pipeline = null;
let engineReady = false;
let audioWatchdog = null;
let lastHeartbeat = -1;
let staleChecks = 0;

function stopAudioWatchdog() {
  if (audioWatchdog !== null) {
    clearInterval(audioWatchdog);
    audioWatchdog = null;
  }
  lastHeartbeat = -1;
  staleChecks = 0;
}

/* Audio-path watchdog: the worker bumps a heartbeat per block. If it stops
 * advancing, the graph is stuck and the tab would otherwise stay silent. */
function startAudioWatchdog() {
  stopAudioWatchdog();
  audioWatchdog = setInterval(() => {
    if (!pipeline) {
      return;
    }
    const beat = pipeline.heartbeat();
    if (beat === lastHeartbeat) {
      staleChecks += 1;
      if (staleChecks >= 3) {
        failOpen(ERRORS.E_ENGINE);
      }
    } else {
      lastHeartbeat = beat;
      staleChecks = 0;
    }
  }, 500);
}

function reportFault(code) {
  try {
    void chrome.runtime.sendMessage({ target: 'control', type: 'fault', code });
  } catch {
    /* service worker may be asleep; state is still degraded locally. */
  }
}

function failOpen(code) {
  stopAudioWatchdog();
  if (pipeline) {
    pipeline.stop();
    pipeline = null;
  }
  if (sourceNode && audioContext) {
    try {
      sourceNode.connect(audioContext.destination);
    } catch {
      /* best effort */
    }
  }
  reportFault(code);
}

function teardown() {
  stopAudioWatchdog();
  if (pipeline) {
    pipeline.stop();
    pipeline = null;
  }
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
  engineReady = false;
}

async function start(payload) {
  const streamId = payload.streamId;
  if (typeof streamId !== 'string' || streamId.length === 0) {
    return { ok: false, code: ERRORS.E_SCHEMA };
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
    pipeline = await createPipeline({
      audioContext,
      source: sourceNode,
      channels: 2,
      sampleRate: audioContext.sampleRate,
      strength: payload.strength,
      onFault: (code) => failOpen(code ?? ERRORS.E_ENGINE),
    });
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }
    engineReady = true;
    startAudioWatchdog();
  } catch (error) {
    teardown();
    return { ok: false, code: error?.code ?? ERRORS.E_ENGINE };
  }

  return {
    ok: true,
    mode: 'processed',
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
  if (payload.command === 'set') {
    const strength = pipeline ? pipeline.setStrength(payload.strength) : null;
    sendResponse({ ok: true, strength });
    return false;
  }
  if (payload.command === 'diagnostics') {
    sendResponse({
      ok: true,
      state: audioContext ? 'active' : 'idle',
      engineReady,
      sampleRate: audioContext?.sampleRate ?? null,
      stats: pipeline ? pipeline.stats() : null,
      heartbeat: pipeline ? pipeline.heartbeat() : null,
    });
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

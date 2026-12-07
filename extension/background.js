/*
 * Control plane: tab capture, offscreen lifecycle, session/protocol, fail-open.
 * Never keeps audio state; the offscreen document owns the audio graph.
 */
import { ERRORS, makeEnvelope, validateEnvelope } from './shared/protocol.js';
import {
  Event,
  State,
  isRunning,
  transition,
} from './shared/state-machine.js';

const OFFSCREEN_URL = 'offscreen.html';
const COMMAND_TIMEOUT_MS = 2000;
const DRM_HOSTS = [
  'netflix.com',
  'primevideo.com',
  'disneyplus.com',
  'hulu.com',
  'max.com',
  'hbomax.com',
  'spotify.com',
  'music.apple.com',
  'tv.apple.com',
];

let state = State.IDLE;
let session = null;
let tabId = null;
let seq = 0;
let sessionCounter = 0;

function advance(event) {
  const next = transition(state, event);
  if (next !== null) {
    state = next;
  }
  void persist();
  return state;
}

async function persist() {
  try {
    await chrome.storage.session.set({
      safi_state: { state, session, tabId, seq },
    });
  } catch {
    /* storage.session may be unavailable in tests; state stays in memory. */
  }
}

async function restore() {
  try {
    const stored = await chrome.storage.session.get('safi_state');
    const snapshot = stored?.safi_state;
    if (!snapshot || typeof snapshot.state !== 'string') {
      return;
    }
    session = snapshot.session ?? null;
    tabId = Number.isInteger(snapshot.tabId) ? snapshot.tabId : null;
    seq = Number.isInteger(snapshot.seq) ? snapshot.seq : 0;
    state = snapshot.state === State.ACTIVE ? State.DEGRADED : snapshot.state;
    sessionCounter = Math.max(sessionCounter, 0);
  } catch {
    /* ignore corrupt snapshots */
  }
}

function isDrmHost(url) {
  try {
    const host = new URL(url).hostname;
    return DRM_HOSTS.some(
      (drm) => host === drm || host.endsWith(`.${drm}`),
    );
  } catch {
    return false;
  }
}

async function ensureUnmuted(id) {
  if (!Number.isInteger(id) || id < 0) {
    return;
  }
  try {
    await chrome.tabs.update(id, { muted: false });
  } catch {
    /* tab may be gone; unmute is best-effort and idempotent. */
  }
}

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) {
    return;
  }
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA'],
    justification: 'Capture tab audio and route it through the local DSP engine.',
  });
}

function sendToOffscreen(command, payload) {
  return new Promise((resolve) => {
    const envelope = makeEnvelope({
      session,
      seq: seq++,
      type: 'cmd',
      payload: { command, ...payload },
    });
    if (!validateEnvelope(envelope).ok) {
      resolve({ ok: false, code: ERRORS.E_SCHEMA });
      return;
    }

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ ok: false, code: ERRORS.E_TIMEOUT });
      }
    }, COMMAND_TIMEOUT_MS);

    try {
      chrome.runtime.sendMessage({ target: 'offscreen', envelope }, (response) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          resolve({ ok: false, code: ERRORS.E_OFFSCREEN });
          return;
        }
        resolve(response ?? { ok: false, code: ERRORS.E_OFFSCREEN });
      });
    } catch {
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, code: ERRORS.E_OFFSCREEN });
    }
  });
}

async function start(message) {
  if (state === State.STARTING || isRunning(state)) {
    return { ok: false, code: ERRORS.E_BUSY, state };
  }
  const requestedTab = Number(message.tabId);
  if (!Number.isInteger(requestedTab) || requestedTab < 0 ||
      typeof message.streamId !== 'string' || message.streamId.length === 0) {
    return { ok: false, code: ERRORS.E_SCHEMA, state };
  }

  try {
    const tab = await chrome.tabs.get(requestedTab);
    if (!tab || typeof tab.url === 'string' && isDrmHost(tab.url)) {
      return { ok: false, code: ERRORS.E_DRM, state };
    }
  } catch {
    return { ok: false, code: ERRORS.E_TAB_CLOSED, state };
  }

  tabId = requestedTab;
  session = `s${++sessionCounter}-${Date.now().toString(36)}`;
  seq = 0;
  advance(Event.START);

  try {
    await ensureOffscreen();
    const response = await sendToOffscreen('start', {
      tabId,
      streamId: message.streamId,
    });
    if (response.ok && response.mode === 'processed') {
      advance(Event.READY);
      return { ok: true, state, session, mode: 'processed' };
    }
    if (response.ok) {
      /* Audio is flowing unprocessed through the offscreen graph: degraded,
         but do NOT unmute the tab or it would play twice. */
      advance(Event.FAULT);
      return { ok: true, state, session, mode: response.mode ?? 'unknown' };
    }
    advance(Event.FAULT);
    try {
      await chrome.offscreen.closeDocument();
    } catch {
      /* nothing to close */
    }
    await ensureUnmuted(tabId);
    return { ok: false, code: response.code ?? ERRORS.E_ENGINE, state };
  } catch (error) {
    advance(Event.FAIL);
    try {
      await chrome.offscreen.closeDocument();
    } catch {
      /* nothing to close */
    }
    await ensureUnmuted(tabId);
    return {
      ok: false,
      code: error?.code ?? ERRORS.E_OFFSCREEN,
      state,
      message: String(error?.message ?? error),
    };
  }
}

async function stop() {
  if (state === State.IDLE) {
    return { ok: true, state };
  }
  advance(Event.STOP);
  try {
    await sendToOffscreen('stop', {});
  } finally {
    await ensureUnmuted(tabId);
    try {
      await chrome.offscreen.closeDocument();
    } catch {
      /* no document or already closed */
    }
    advance(Event.STOPPED);
    session = null;
    tabId = null;
  }
  return { ok: true, state };
}

async function handleMessage(message) {
  if (!message || typeof message.type !== 'string') {
    return { ok: false, code: ERRORS.E_SCHEMA, state };
  }
  if (message.type === 'ping') {
    return { ok: true, state, session };
  }
  if (message.type === 'start') {
    return start(message);
  }
  if (message.type === 'stop') {
    return stop();
  }
  if (message.type === 'fault') {
    if (isRunning(state)) {
      advance(Event.FAULT);
    }
    return { ok: true, state, session };
  }
  return { ok: false, code: ERRORS.E_SCHEMA, state };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id) {
    return false;
  }
  if (!message || message.target === 'offscreen') {
    return false;
  }
  handleMessage(message)
    .then(sendResponse)
    .catch((error) => {
      sendResponse({
        ok: false,
        code: ERRORS.E_OFFSCREEN,
        state,
        message: String(error?.message ?? error),
      });
    });
  return true;
});

chrome.tabs.onRemoved.addListener((closedTabId) => {
  if (closedTabId !== tabId) {
    return;
  }
  void stop();
});

void restore();

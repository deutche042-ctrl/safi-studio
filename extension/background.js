/*
 * Control plane adapter: chrome.* effects + control-plane policy from
 * shared/controller.js. No audio state lives here.
 */
import { ERRORS } from './shared/protocol.js';
import { createController } from './shared/controller.js';

const OFFSCREEN_URL = 'offscreen.html';
const COMMAND_TIMEOUT_MS = 2000;

function sendToOffscreen(envelope) {
  return new Promise((resolve) => {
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

async function persist(snapshot) {
  try {
    await chrome.storage.session.set({ safi_state: snapshot });
  } catch {
    /* storage.session may be unavailable; memory state still works. */
  }
}

const controller = createController({
  effects: {
    getTabUrl: async (id) => {
      const tab = await chrome.tabs.get(id);
      return tab?.url ?? null;
    },
    unmute: async (id) => {
      await chrome.tabs.update(id, { muted: false });
    },
    ensureOffscreen: async () => {
      if (await chrome.offscreen.hasDocument()) {
        return;
      }
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_URL,
        reasons: ['USER_MEDIA'],
        justification: 'Capture tab audio and route it through the local DSP engine.',
      });
    },
    closeOffscreen: async () => {
      await chrome.offscreen.closeDocument();
    },
    dispatch: sendToOffscreen,
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
    onState: (snapshot) => {
      void persist(snapshot);
    },
  },
  config: {
    watchdogMs: 1000,
    watchdogMaxMisses: 2,
  },
});

async function handleMessage(message) {
  if (!message || typeof message.type !== 'string') {
    return { ok: false, code: ERRORS.E_SCHEMA, state: controller.state };
  }
  if (message.type === 'ping') {
    return controller.ping();
  }
  if (message.type === 'start') {
    return controller.start(message);
  }
  if (message.type === 'stop') {
    return controller.stop();
  }
  if (message.type === 'fault') {
    return controller.onFault(message.code);
  }
  return { ok: false, code: ERRORS.E_SCHEMA, state: controller.state };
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
        state: controller.state,
        message: String(error?.message ?? error),
      });
    });
  return true;
});

chrome.tabs.onRemoved.addListener((closedTabId) => {
  if (closedTabId !== controller.tabId) {
    return;
  }
  void controller.stop();
});

async function restore() {
  try {
    const stored = await chrome.storage.session.get('safi_state');
    controller.restore(stored?.safi_state);
  } catch {
    /* ignore corrupt snapshots */
  }
}

void restore();

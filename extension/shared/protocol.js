/*
 * Wire protocol between popup, service worker, and the offscreen document.
 * Pure module: no chrome.* calls, so Node can unit-test it.
 */
export const PROTOCOL_VERSION = 1;
export const MAX_PAYLOAD_BYTES = 4096;
export const MAX_ID_LENGTH = 64;

export const ERRORS = Object.freeze({
  E_DRM: 'E_DRM',
  E_NO_AUDIO: 'E_NO_AUDIO',
  E_CAPTURE: 'E_CAPTURE',
  E_ENGINE: 'E_ENGINE',
  E_OFFSCREEN: 'E_OFFSCREEN',
  E_TAB_CLOSED: 'E_TAB_CLOSED',
  E_TIMEOUT: 'E_TIMEOUT',
  E_BUSY: 'E_BUSY',
  E_SCHEMA: 'E_SCHEMA',
  E_MEMORY: 'E_MEMORY',
});

const ENVELOPE_TYPES = new Set(['cmd', 'evt']);

function newId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function byteLength(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

export function makeEnvelope({ session, seq, type, payload = {}, ts = Date.now(), id }) {
  return {
    v: PROTOCOL_VERSION,
    id: id ?? newId(),
    session,
    seq,
    ts,
    type,
    payload,
  };
}

export function validateEnvelope(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, reason: 'envelope must be an object' };
  }
  if (value.v !== PROTOCOL_VERSION) {
    return { ok: false, reason: 'unsupported protocol version' };
  }
  if (typeof value.id !== 'string' || value.id.length === 0 ||
      value.id.length > MAX_ID_LENGTH) {
    return { ok: false, reason: 'invalid id' };
  }
  if (typeof value.session !== 'string' || value.session.length === 0 ||
      value.session.length > MAX_ID_LENGTH) {
    return { ok: false, reason: 'invalid session' };
  }
  if (!Number.isInteger(value.seq) || value.seq < 0 || value.seq > 1e9) {
    return { ok: false, reason: 'invalid seq' };
  }
  if (typeof value.ts !== 'number' || !Number.isFinite(value.ts) || value.ts <= 0) {
    return { ok: false, reason: 'invalid ts' };
  }
  if (!ENVELOPE_TYPES.has(value.type)) {
    return { ok: false, reason: 'invalid type' };
  }
  if (value.payload === null || typeof value.payload !== 'object' ||
      Array.isArray(value.payload)) {
    return { ok: false, reason: 'invalid payload' };
  }
  let size = 0;
  try {
    size = byteLength(value.payload);
  } catch {
    return { ok: false, reason: 'payload is not serializable' };
  }
  if (size > MAX_PAYLOAD_BYTES) {
    return { ok: false, reason: 'payload too large' };
  }
  return { ok: true };
}

export function isErrorCode(code) {
  return Object.prototype.hasOwnProperty.call(ERRORS, code);
}

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ERRORS,
  MAX_PAYLOAD_BYTES,
  PROTOCOL_VERSION,
  isErrorCode,
  makeEnvelope,
  validateEnvelope,
} from '../shared/protocol.js';

test('makeEnvelope fills the wire fields', () => {
  const envelope = makeEnvelope({
    session: 's1',
    seq: 3,
    type: 'cmd',
    payload: { command: 'start' },
    ts: 1000,
    id: 'fixed-id',
  });
  assert.deepEqual(envelope, {
    v: PROTOCOL_VERSION,
    id: 'fixed-id',
    session: 's1',
    seq: 3,
    ts: 1000,
    type: 'cmd',
    payload: { command: 'start' },
  });
  assert.equal(validateEnvelope(envelope).ok, true);
});

test('validateEnvelope rejects a wrong protocol version', () => {
  const envelope = makeEnvelope({ session: 's1', seq: 0, type: 'cmd' });
  assert.equal(validateEnvelope({ ...envelope, v: 2 }).ok, false);
});

test('validateEnvelope rejects malformed identifiers', () => {
  const envelope = makeEnvelope({ session: 's1', seq: 0, type: 'cmd' });
  assert.equal(validateEnvelope({ ...envelope, session: '' }).ok, false);
  assert.equal(validateEnvelope({ ...envelope, id: 'x'.repeat(80) }).ok, false);
  assert.equal(validateEnvelope(null).ok, false);
  assert.equal(validateEnvelope([]).ok, false);
});

test('validateEnvelope rejects bad seq, ts, type and payload', () => {
  const envelope = makeEnvelope({ session: 's1', seq: 0, type: 'cmd' });
  assert.equal(validateEnvelope({ ...envelope, seq: -1 }).ok, false);
  assert.equal(validateEnvelope({ ...envelope, seq: 1.5 }).ok, false);
  assert.equal(validateEnvelope({ ...envelope, ts: 0 }).ok, false);
  assert.equal(validateEnvelope({ ...envelope, type: 'audio' }).ok, false);
  assert.equal(validateEnvelope({ ...envelope, payload: [] }).ok, false);
  assert.equal(validateEnvelope({ ...envelope, payload: null }).ok, false);
});

test('validateEnvelope enforces the payload budget', () => {
  const envelope = makeEnvelope({ session: 's1', seq: 0, type: 'cmd' });
  const oversized = { ...envelope, payload: { blob: 'x'.repeat(MAX_PAYLOAD_BYTES) } };
  assert.equal(validateEnvelope(oversized).ok, false);
});

test('error codes are frozen and cover the documented failures', () => {
  assert.equal(Object.isFrozen(ERRORS), true);
  for (const code of [
    'E_DRM',
    'E_NO_AUDIO',
    'E_CAPTURE',
    'E_ENGINE',
    'E_OFFSCREEN',
    'E_TAB_CLOSED',
    'E_TIMEOUT',
    'E_BUSY',
    'E_SCHEMA',
    'E_MEMORY',
  ]) {
    assert.equal(isErrorCode(code), true);
  }
  assert.equal(isErrorCode('E_UNKNOWN'), false);
});

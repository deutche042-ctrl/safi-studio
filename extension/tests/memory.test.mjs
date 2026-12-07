import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HEAP_LIMIT_BYTES,
  evaluateMemory,
} from '../shared/memory-governor.js';

test('memory governor accepts a healthy heap', () => {
  const verdict = evaluateMemory({ usedHeapBytes: 32 * 1024 * 1024 });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.action, 'none');
  assert.equal(verdict.limitBytes, HEAP_LIMIT_BYTES);
});

test('memory governor fails open above the guard', () => {
  const verdict = evaluateMemory({ usedHeapBytes: HEAP_LIMIT_BYTES + 1 });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.action, 'fail-open');
  assert.equal(verdict.code, 'E_MEMORY');
});

test('memory governor ignores unavailable or corrupt readings', () => {
  assert.equal(evaluateMemory({}).ok, true);
  assert.equal(evaluateMemory({ usedHeapBytes: Number.NaN }).ok, true);
  assert.equal(evaluateMemory({ usedHeapBytes: -1 }).ok, true);
  assert.equal(evaluateMemory({ usedHeapBytes: Number.POSITIVE_INFINITY }).ok, true);
});

test('memory governor respects a custom budget', () => {
  const verdict = evaluateMemory({ usedHeapBytes: 2048, limitBytes: 1024 });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.limitBytes, 1024);
});

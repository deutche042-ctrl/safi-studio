/*
 * Memory governor: the T1 engine has a fixed 64MB WASM heap and small buffers,
 * so the only unbounded growth risk is the JS heap. When it crosses the guard,
 * drop to fail-open rather than letting the tab hit OOM.
 */
export const HEAP_LIMIT_BYTES = 256 * 1024 * 1024;

export function evaluateMemory({ usedHeapBytes = 0, limitBytes = HEAP_LIMIT_BYTES } = {}) {
  if (!Number.isFinite(usedHeapBytes) || usedHeapBytes < 0) {
    return { ok: true, action: 'none', usedHeapBytes: 0, limitBytes };
  }
  if (usedHeapBytes > limitBytes) {
    return {
      ok: false,
      action: 'fail-open',
      code: 'E_MEMORY',
      usedHeapBytes,
      limitBytes,
    };
  }
  return { ok: true, action: 'none', usedHeapBytes, limitBytes };
}

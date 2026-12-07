// WASM smoke test for the Safi-Studio C ABI.
// Usage: node engine/tests/wasm_smoke.mjs build-wasm/safi_dsp.mjs
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

let failures = 0;
let checks = 0;

function check(ok, label) {
  checks += 1;
  if (ok) {
    console.log(`ok   ${label}`);
  } else {
    failures += 1;
    console.error(`FAIL ${label}`);
  }
}

const jsPath = resolve(process.argv[2] ?? 'build-wasm/safi_dsp.mjs');
const factory = (await import(pathToFileURL(jsPath).href)).default;
const mod = await factory();

const heap = () =>
  mod.HEAPF32 ?? new Float32Array(mod.wasmMemory.buffer);

check(typeof mod._safi_dsp_create === 'function', 'C ABI is exported');

const dsp = mod._safi_dsp_create(48000, 2);
check(dsp !== 0, 'create stereo 48 kHz');
check(mod._safi_dsp_create(0, 2) === 0, 'create rejects invalid rate');
check(mod._safi_dsp_hop_size() === 256, 'hop size is 256');
check(mod._safi_dsp_fft_selftest() === 0, 'KISS FFT round-trip');
check(mod._safi_dsp_latency_frames(dsp) === 0, 'latency is 0 before STFT');

const frames = 512;
const channels = 2;
const samples = frames * channels;
const inPtr = mod._malloc(samples * 4);
const outPtr = mod._malloc(samples * 4);

let h = heap();
const inBase = inPtr >> 2;
for (let i = 0; i < samples; i += 1) {
  h[inBase + i] = 0.25 * Math.sin(0.01 * i);
}

check(mod._safi_dsp_process(dsp, inPtr, outPtr, frames) === frames,
  'process returns frame count');

h = heap();
const outBase = outPtr >> 2;
let bitExact = true;
for (let i = 0; i < samples; i += 1) {
  if (h[outBase + i] !== h[inBase + i]) {
    bitExact = false;
    break;
  }
}
check(bitExact, 'passthrough is bit-exact');

h = heap();
h[inBase] = Number.NaN;
h[inBase + 1] = Number.POSITIVE_INFINITY;
check(mod._safi_dsp_process(dsp, inPtr, outPtr, frames) === frames,
  'process sanitizes non-finite input');
h = heap();
check(Number.isFinite(h[outBase]) && Number.isFinite(h[outBase + 1]),
  'non-finite samples become finite');

check(mod._safi_dsp_process(dsp, inPtr, inPtr, frames) === frames,
  'in-place processing accepted');
check(mod._safi_dsp_process(dsp, 0, outPtr, 8) === -1,
  'NULL input returns SAFI_E_INVALID');
check(mod._safi_dsp_process(dsp, inPtr, outPtr, 65537) === -1,
  'oversized block rejected');

mod._safi_dsp_set_mode(dsp, 1);
mod._safi_dsp_set_strength(dsp, 1.0);
check(mod._safi_dsp_process(dsp, inPtr, outPtr, 128) === 128,
  'QDSP mode processes in P1 shell');

mod._free(inPtr);
mod._free(outPtr);
mod._safi_dsp_destroy(dsp);

console.log(`\n${checks} checks, ${failures} failures`);
if (failures !== 0) {
  process.exitCode = 1;
}

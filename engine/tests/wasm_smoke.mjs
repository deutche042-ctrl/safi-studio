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

const heap = () => mod.HEAPF32 ?? new Float32Array(mod.wasmMemory.buffer);

check(typeof mod._safi_dsp_create === 'function', 'C ABI is exported');

const dsp = mod._safi_dsp_create(48000, 2);
check(dsp !== 0, 'create stereo 48 kHz');
check(mod._safi_dsp_create(0, 2) === 0, 'create rejects invalid rate');
check(mod._safi_dsp_hop_size() === 256, 'hop size is 256');
check(mod._safi_dsp_fft_selftest() === 0, 'KISS FFT round-trip');
check(typeof mod._safi_dsp_set_profile === 'function', 'profile setter exported');
check(typeof mod._safi_dsp_set_ducking === 'function', 'ducking setter exported');
check(typeof mod._safi_dsp_set_music_preserve === 'function',
  'music preserve setter exported');
mod._safi_dsp_set_profile(dsp, 2);
mod._safi_dsp_set_ducking(dsp, 1.0);
mod._safi_dsp_set_music_preserve(dsp, 0.5);
check(Number.isFinite(mod._safi_dsp_debug_makeup(dsp)), 'debug getters exported');
const debugMusic = mod._safi_dsp_debug_music(dsp);
check(debugMusic >= 0 && debugMusic <= 1, 'music debug getter is bounded');
check(mod._safi_dsp_latency_frames(dsp) === 1024, 'latency is 1024 frames');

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
  'passthrough returns frame count');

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
  'passthrough sanitizes non-finite input');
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

h = heap();
for (let i = 0; i < samples; i += 1) {
  const t = i / channels / 48000;
  const value = 0.4 * Math.sin(2 * Math.PI * 440 * t);
  h[inBase + i] = value;
}

let qdspOk = true;
for (let block = 0; block < 40; block += 1) {
  if (mod._safi_dsp_process(dsp, inPtr, outPtr, frames) !== frames) {
    qdspOk = false;
    break;
  }
}
h = heap();
let peak = 0;
for (let i = 0; i < samples; i += 1) {
  if (!Number.isFinite(h[outBase + i])) {
    qdspOk = false;
    break;
  }
  peak = Math.max(peak, Math.abs(h[outBase + i]));
}
check(qdspOk, 'QDSP processes frames and stays finite');
check(peak > 1e-3, 'QDSP output is not silent after warm-up');

mod._free(inPtr);
mod._free(outPtr);
mod._safi_dsp_destroy(dsp);

console.log(`\n${checks} checks, ${failures} failures`);
if (failures !== 0) {
  process.exitCode = 1;
}

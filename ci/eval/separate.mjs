/* Run the shipped WASM engine over the generated corpus, writing wet.wav per case.
 * Usage: node ci/eval/separate.mjs <safi_dsp.mjs> [outDir]
 * Env: SAFI_PROFILE (0..2), SAFI_STRENGTH (0..1), SAFI_DUCKING (0.1..1),
 *      SAFI_MUSIC_PRESERVE (0..1; 0 keeps the legacy suppression path). */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readWav, writeWav16 } from './wav.mjs';

const jsPath = process.argv[2] || 'build-wasm/safi_dsp.mjs';
const outDir = process.argv[3] || 'ci/eval/out';
const BLOCK = 128;

const factory = (await import(pathToFileURL(jsPath).href)).default;
const mod = await factory();
const heap = () => mod.HEAPF32 ?? new Float32Array(mod.wasmMemory.buffer);

const profile = Number.isFinite(Number(process.env.SAFI_PROFILE)) ? Number(process.env.SAFI_PROFILE) : 0;
const strength = Number.isFinite(Number(process.env.SAFI_STRENGTH)) ? Number(process.env.SAFI_STRENGTH) : 1;
const ducking = Number.isFinite(Number(process.env.SAFI_DUCKING)) ? Number(process.env.SAFI_DUCKING) : 1;
const musicPreserve = Number.isFinite(Number(process.env.SAFI_MUSIC_PRESERVE))
  ? Math.max(0, Math.min(1, Number(process.env.SAFI_MUSIC_PRESERVE)))
  : 0;

if (mod._safi_dsp_fft_selftest() !== 0) {
  throw new Error('engine fft selftest failed');
}

const cases = readdirSync(outDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => existsSync(join(outDir, name, 'meta.json')))
  .sort();

for (const id of cases) {
  const meta = JSON.parse(readFileSync(join(outDir, id, 'meta.json'), 'utf8'));
  const mix = readWav(join(outDir, id, 'mix.wav'));
  const channels = mix.channels;
  const frames = mix.frames;

  const dsp = mod._safi_dsp_create(mix.sampleRate, channels);
  if (!dsp) throw new Error('create failed for ' + id);
  mod._safi_dsp_set_mode(dsp, 1);
  mod._safi_dsp_set_strength(dsp, strength);
  mod._safi_dsp_set_profile(dsp, profile);
  mod._safi_dsp_set_ducking(dsp, ducking);
  if (typeof mod._safi_dsp_set_music_preserve === 'function') {
    mod._safi_dsp_set_music_preserve(dsp, musicPreserve);
  }

  const inPtr = mod._malloc(BLOCK * channels * 4);
  const outPtr = mod._malloc(BLOCK * channels * 4);
  if (!inPtr || !outPtr) throw new Error('malloc failed');

  const wet = new Float32Array(frames * channels);
  let offset = 0;
  while (offset < frames) {
    const block = Math.min(BLOCK, frames - offset);
    let h = heap();
    const inBase = inPtr >> 2;
    for (let i = 0; i < block * channels; i += 1) {
      h[inBase + i] = mix.samples[offset * channels + i];
    }
    const processed = mod._safi_dsp_process(dsp, inPtr, outPtr, block);
    if (processed !== block) throw new Error('process failed at frame ' + offset);
    h = heap();
    const outBase = outPtr >> 2;
    for (let i = 0; i < block * channels; i += 1) {
      wet[offset * channels + i] = h[outBase + i];
    }
    offset += block;
  }

  mod._free(inPtr);
  mod._free(outPtr);
  mod._safi_dsp_destroy(dsp);

  writeWav16(join(outDir, id, 'wet.wav'), channels, mix.sampleRate, wet);
  console.log('separate: ' + id + ' (' + meta.category + ') -> wet.wav');
}

console.log('separate: ' + cases.length + ' cases done');

/* Deterministic, license-clean speech/music corpus for quality evaluation.
 *
 * Every sample is synthesized here (no third-party audio is ever bundled), yet
 * the material is far more realistic than the pure tones in engine/tests:
 * structured music (bass/chords/lead/kick/snare/hats with a chord progression
 * and a real rhythm) plus formant-based speech with consonants, vowel glides
 * and phrase pauses. Ground-truth stems are written alongside each mixture so
 * BSS-Eval metrics can be computed.
 *
 * Runs on GitHub Actions only:  node ci/eval/corpus.mjs <outDir>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeWav16 } from './wav.mjs';

const TAU = Math.PI * 2;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------------------------------------------------------------- biquads */

function biquad(sr, type, f, q) {
  const w0 = (TAU * f) / sr;
  const c = Math.cos(w0);
  const s = Math.sin(w0);
  const alpha = s / (2 * q);
  const a0 = 1 + alpha;
  const a1 = -2 * c;
  const a2 = 1 - alpha;
  let b0;
  let b1;
  let b2;
  if (type === 'lp') {
    b0 = (1 - c) / 2;
    b1 = 1 - c;
    b2 = (1 - c) / 2;
  } else if (type === 'hp') {
    b0 = (1 + c) / 2;
    b1 = -(1 + c);
    b2 = (1 + c) / 2;
  } else {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

function applyBiquad(input, co) {
  const [b0, b1, b2, a1, a2] = co;
  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i += 1) {
    const x = input[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    out[i] = y;
  }
  return out;
}

/* ---------------------------------------------------------------- helpers */

function rms(array) {
  let sum = 0;
  for (let i = 0; i < array.length; i += 1) sum += array[i] * array[i];
  return Math.sqrt(sum / array.length);
}

function scaleTo(array, target) {
  const r = rms(array);
  const gain = r > 1e-9 ? target / r : 0;
  for (let i = 0; i < array.length; i += 1) array[i] *= gain;
  return array;
}

function applyEnv(buffer, sr, attack, release) {
  const n = buffer.length;
  const a = Math.max(1, Math.round(attack * sr));
  const r = Math.max(1, Math.round(release * sr));
  for (let i = 0; i < n; i += 1) {
    let e = 1;
    if (i < a) e = i / a;
    else if (i > n - r) e = (n - i) / r;
    buffer[i] *= e > 0 ? e : 0;
  }
}

function panGains(pan) {
  const p = Math.max(-1, Math.min(1, pan));
  return [Math.sqrt(0.5 * (1 - p)), Math.sqrt(0.5 * (1 + p))];
}

/* ------------------------------------------------------------------ music */

function makeMusic(sr, seconds, seed, opts) {
  const o = opts || {};
  const mode = o.mode || 'full';
  const rng = mulberry32(seed);
  const N = Math.round(seconds * sr);
  const L = new Float32Array(N);
  const R = new Float32Array(N);

  const tempo = 100;
  const beat = 60 / tempo;
  const bar = 4 * beat;
  const roots = [110.0, 87.31, 130.81, 98.0];
  const triads = [
    [220.0, 261.63, 329.63],
    [174.61, 220.0, 261.63],
    [261.63, 329.63, 392.0],
    [196.0, 246.94, 293.66]
  ];
  const scale = [220.0, 246.94, 261.63, 293.66, 329.63, 392.0, 440.0, 493.88];

  const wantPad = mode !== 'side';
  const wantBass = mode !== 'side';
  const wantKick = mode !== 'side';
  const wantSnare = mode !== 'side';
  const wantLead = mode !== 'center';
  const wantHats = mode !== 'center';

  if (wantPad) {
    for (let b = 0; b * bar < seconds; b += 1) {
      const start = Math.round(b * bar * sr);
      const len = Math.min(Math.round(bar * sr), N - start);
      const tones = triads[b % 4];
      for (let j = 0; j < tones.length; j += 1) {
        const f = tones[j];
        const pan = mode === 'center' ? 0 : [-0.7, 0.0, 0.7][j];
        const [gl, gr] = panGains(pan);
        for (let i = 0; i < len; i += 1) {
          const t = i / sr;
          const env =
            Math.min(1, i / (0.25 * sr)) * Math.min(1, (len - i) / (0.25 * sr));
          let v = 0;
          for (let h = 1; h <= 6; h += 1) v += Math.sin(TAU * f * h * t) / h;
          v *= 0.5 * env * (0.9 + 0.1 * Math.sin(TAU * 0.3 * t + j));
          L[start + i] += v * gl;
          R[start + i] += v * gr;
        }
      }
    }
  }

  if (wantBass) {
    for (let b = 0; b * bar < seconds; b += 1) {
      const root = roots[b % 4];
      for (let q = 0; q < 4; q += 1) {
        const start = Math.round((b * bar + q * beat) * sr);
        if (start >= N) continue;
        const len = Math.max(0, Math.min(Math.round(0.9 * beat * sr), N - start));
        for (let i = 0; i < len; i += 1) {
          const t = i / sr;
          const env = Math.exp(-i / (0.5 * sr)) * Math.min(1, i / (0.005 * sr));
          let v =
            Math.sin(TAU * root * t) +
            0.3 * Math.sin(TAU * root * 2 * t) +
            0.12 * Math.sin(TAU * root * 3 * t);
          v *= 0.7 * env * 0.707;
          L[start + i] += v;
          R[start + i] += v;
        }
      }
    }
  }

  if (wantLead) {
    const step = beat / 2;
    const total = Math.floor(seconds / step);
    for (let q = 0; q < total; q += 1) {
      if (rng() < 0.35) continue;
      const f = scale[Math.floor(rng() * scale.length)];
      const start = Math.round(q * step * sr);
      const len = Math.min(Math.round(0.45 * beat * sr), N - start);
      const [gl, gr] = panGains(0.55);
      for (let i = 0; i < len; i += 1) {
        const t = i / sr;
        const env = Math.exp(-i / (0.12 * sr)) * Math.min(1, i / (0.008 * sr));
        const v = (Math.sin(TAU * f * t) + 0.4 * Math.sin(TAU * f * 2 * t)) * 0.4 * env;
        L[start + i] += v * gl;
        R[start + i] += v * gr;
      }
    }
  }

  if (wantKick) {
    for (let b = 0; b * bar < seconds; b += 1) {
      for (const q of [0, 2]) {
        const start = Math.round((b * bar + q * beat) * sr);
        if (start >= N) continue;
        const len = Math.max(0, Math.min(Math.round(0.18 * sr), N - start));
        let phase = 0;
        for (let i = 0; i < len; i += 1) {
          const t = i / sr;
          const f = 140 * Math.exp(-t / 0.03) + 45;
          phase += (TAU * f) / sr;
          const env = Math.exp(-t / 0.09) * Math.min(1, i / 30);
          const click = i < 300 ? (rng() * 2 - 1) * 0.3 * (1 - i / 300) : 0;
          const v = Math.sin(phase) * 0.9 * env + click;
          L[start + i] += v * 0.707;
          R[start + i] += v * 0.707;
        }
      }
    }
  }

  if (wantSnare) {
    for (let b = 0; b * bar < seconds; b += 1) {
      for (const q of [1, 3]) {
        const start = Math.round((b * bar + q * beat) * sr);
        if (start >= N) continue;
        const len = Math.max(0, Math.min(Math.round(0.2 * sr), N - start));
        const noise = new Float32Array(len);
        for (let i = 0; i < len; i += 1) {
          noise[i] = (rng() * 2 - 1) * Math.exp(-i / (0.06 * sr));
        }
        const hp = applyBiquad(noise, biquad(sr, 'hp', 1200, 0.7));
        for (let i = 0; i < len; i += 1) {
          const t = i / sr;
          const tone = Math.sin(TAU * 190 * t) * 0.35 * Math.exp(-i / (0.04 * sr));
          const v = (hp[i] * 0.6 + tone) * 0.8 * 0.707;
          L[start + i] += v;
          R[start + i] += v;
        }
      }
    }
  }

  if (wantHats) {
    const step = beat / 2;
    const total = Math.floor(seconds / step);
    for (let q = 0; q < total; q += 1) {
      const start = Math.round(q * step * sr);
      const len = Math.min(Math.round(0.05 * sr), N - start);
      const noise = new Float32Array(len);
      for (let i = 0; i < len; i += 1) {
        noise[i] = (rng() * 2 - 1) * Math.exp(-i / (0.012 * sr));
      }
      const hpf = applyBiquad(noise, biquad(sr, 'hp', 6500, 0.7));
      const [gl, gr] = panGains(-0.5);
      for (let i = 0; i < len; i += 1) {
        L[start + i] += hpf[i] * 0.35 * gl;
        R[start + i] += hpf[i] * 0.35 * gr;
      }
    }
  }

  const target = typeof o.rms === 'number' ? o.rms : 0.08;
  let energy = 0;
  for (let i = 0; i < N; i += 1) energy += L[i] * L[i] + R[i] * R[i];
  const gain = energy > 1e-12 ? target / Math.sqrt(energy / (2 * N)) : 0;
  for (let i = 0; i < N; i += 1) {
    L[i] *= gain;
    R[i] *= gain;
  }
  return { L, R };
}

/* ----------------------------------------------------------------- speech */

const VOWELS = {
  a: [800, 1150, 2800],
  e: [500, 1750, 2450],
  i: [300, 2200, 3000],
  o: [500, 900, 2400],
  u: [320, 800, 2300]
};
const VOWEL_KEYS = Object.keys(VOWELS);
const NASAL = [250, 1000, 2200];

function renderVowel(sr, len, f0a, f0b, formants) {
  const x = new Float32Array(len);
  const maxHarmonic = Math.max(8, Math.floor(4500 / Math.min(f0a, f0b)));
  let phase = 0;
  for (let i = 0; i < len; i += 1) {
    const t = i / len;
    const f0 = f0a + (f0b - f0a) * t;
    phase += (TAU * f0) / sr;
    let s = 0;
    for (let h = 1; h <= maxHarmonic; h += 1) s += Math.sin(phase * h) / h;
    x[i] = s;
  }
  const gains = [1.0, 0.55, 0.25];
  const y = new Float32Array(len);
  for (let fi = 0; fi < 3; fi += 1) {
    const bp = applyBiquad(x, biquad(sr, 'bp', formants[fi], 6));
    for (let i = 0; i < len; i += 1) y[i] += gains[fi] * bp[i];
  }
  for (let i = 0; i < len; i += 1) y[i] = y[i] * 0.9 + x[i] * 0.06;
  applyEnv(y, sr, 0.02, 0.03);
  return y;
}

function renderFricative(sr, len, rng, center) {
  const x = new Float32Array(len);
  for (let i = 0; i < len; i += 1) x[i] = rng() * 2 - 1;
  const bp = applyBiquad(x, biquad(sr, 'bp', center, 2));
  const hp = applyBiquad(bp, biquad(sr, 'hp', 2500, 0.7));
  applyEnv(hp, sr, 0.01, 0.015);
  return hp;
}

function renderPlosive(sr, len, rng) {
  const x = new Float32Array(len);
  const burst = Math.min(len, Math.round(0.02 * sr));
  for (let i = 0; i < burst; i += 1) {
    x[i] = (rng() * 2 - 1) * Math.exp(-i / (0.004 * sr));
  }
  return applyBiquad(x, biquad(sr, 'bp', 2500, 1.2));
}

function buildPhones(seconds, rng, melody, pauseProb) {
  const phones = [];
  let t = 0;
  while (t < seconds - 0.2) {
    if (rng() < pauseProb) {
      const pause = 0.2 + rng() * 0.45;
      phones.push({ type: 'sil', dur: pause });
      t += pause;
      continue;
    }
    const roll = rng();
    let cons = null;
    if (roll < 0.35) cons = { type: 'fric', dur: 0.07 + rng() * 0.05 };
    else if (roll < 0.55) cons = { type: 'plos', dur: 0.04 + rng() * 0.03 };
    else if (roll < 0.7) cons = { type: 'nasal', dur: 0.06 + rng() * 0.04 };
    if (cons) {
      phones.push(cons);
      t += cons.dur;
    }
    const vowel = VOWEL_KEYS[Math.floor(rng() * VOWEL_KEYS.length)];
    const dur = melody ? 0.28 + rng() * 0.25 : 0.11 + rng() * 0.12;
    phones.push({ type: 'vowel', vowel, dur });
    t += dur;
    if (rng() < 0.25) {
      const gap = 0.03 + rng() * 0.06;
      phones.push({ type: 'sil', dur: gap });
      t += gap;
    }
  }
  return phones;
}

function makeSpeech(sr, seconds, seed, opts) {
  const o = opts || {};
  const rng = mulberry32(seed);
  const N = Math.round(seconds * sr);
  const out = new Float32Array(N);
  const melody = Boolean(o.melody);
  const pauseProb = o.pauses ? 0.28 : 0.1;
  const phones = buildPhones(seconds, rng, melody, pauseProb);
  let pos = Math.round(0.1 * sr);
  let f0 = 120 + rng() * 30;
  for (const phone of phones) {
    const len = Math.max(1, Math.round(phone.dur * sr));
    if (pos + len > N) break;
    let seg;
    if (phone.type === 'vowel') {
      const f0b = f0 * (0.9 + rng() * 0.3);
      seg = renderVowel(sr, len, f0, f0b, VOWELS[phone.vowel]);
      f0 = Math.max(90, Math.min(210, f0b));
    } else if (phone.type === 'fric') {
      seg = renderFricative(sr, len, rng, 4500 + rng() * 2000);
      for (let i = 0; i < len; i += 1) seg[i] *= 0.6;
    } else if (phone.type === 'plos') {
      seg = renderPlosive(sr, len, rng);
    } else if (phone.type === 'nasal') {
      seg = renderVowel(sr, len, f0, f0, NASAL);
      for (let i = 0; i < len; i += 1) seg[i] *= 0.5;
    } else {
      seg = new Float32Array(len);
    }
    for (let i = 0; i < len; i += 1) out[pos + i] += seg[i];
    pos += len;
  }

  let processed = out;
  if (o.eq) {
    const hp = applyBiquad(processed, biquad(sr, 'hp', 300, 0.9));
    const lp2 = applyBiquad(hp, biquad(sr, 'lp', 3400, 0.9));
    const peak = applyBiquad(processed, biquad(sr, 'bp', 1800, 1.5));
    const y = new Float32Array(processed.length);
    for (let i = 0; i < y.length; i += 1) y[i] = lp2[i] * 0.85 + peak[i] * 0.25;
    processed = y;
  }
  if (o.compressed) {
    const y = new Float32Array(processed.length);
    let env = 0;
    const atk = Math.exp(-1 / (0.005 * sr));
    const rel = Math.exp(-1 / (0.08 * sr));
    const threshold = 0.1;
    const ratio = 4;
    for (let i = 0; i < y.length; i += 1) {
      const a = Math.abs(processed[i]);
      env = a > env ? atk * env + (1 - atk) * a : rel * env + (1 - rel) * a;
      let g = 1;
      if (env > threshold) g = Math.pow(env / threshold, 1 / ratio - 1);
      y[i] = processed[i] * g;
    }
    processed = y;
  }

  scaleTo(processed, typeof o.rms === 'number' ? o.rms : 0.08);

  if (typeof o.noisy === 'number') {
    const noiseRng = mulberry32(seed + 7);
    const level = rms(processed) / Math.pow(10, o.noisy / 20);
    for (let i = 0; i < processed.length; i += 1) {
      processed[i] += (noiseRng() * 2 - 1) * level;
    }
  }
  return processed;
}

/* ------------------------------------------------------------------ cases */

function interleave(frames, channels, pick) {
  const out = new Float32Array(frames * channels);
  for (let i = 0; i < frames; i += 1) {
    for (let c = 0; c < channels; c += 1) out[i * channels + c] = pick(i, c);
  }
  return out;
}

function makeCase(spec) {
  const sr = spec.sr;
  const channels = spec.channels || 2;
  const seconds = spec.seconds;
  const frames = Math.round(seconds * sr);
  const music = spec.music ? makeMusic(sr, seconds, spec.seed + 101, spec.music) : null;
  const speech = spec.speech ? makeSpeech(sr, seconds, spec.seed + 202, spec.speech) : null;

  const musicAt = (i, c) => {
    if (!music) return 0;
    if (channels === 1) return 0.5 * (music.L[i] + music.R[i]);
    return c === 0 ? music.L[i] : music.R[i];
  };
  const speechAt = (i) => (speech ? speech[i] : 0);

  const mix = interleave(frames, channels, (i, c) => musicAt(i, c) + speechAt(i));
  const speechStem = interleave(frames, channels, (i) => speechAt(i));
  const musicStem = interleave(frames, channels, (i, c) => musicAt(i, c));

  return { sr, channels, seconds, frames, mix, speech: speechStem, music: musicStem };
}

const CASES = [
  { id: 'speech_center_music_side', sr: 48000, seconds: 7, seed: 1, speech: {}, music: { mode: 'side' }, category: 'speech+side-music' },
  { id: 'speech_with_full_music', sr: 48000, seconds: 7, seed: 2, speech: {}, music: { mode: 'full' }, category: 'speech+music' },
  { id: 'speech_with_center_music', sr: 48000, seconds: 7, seed: 3, speech: {}, music: { mode: 'center' }, category: 'speech+center-music' },
  { id: 'music_only_center', sr: 48000, seconds: 6, seed: 4, music: { mode: 'center' }, category: 'music-only' },
  { id: 'music_only_side', sr: 48000, seconds: 6, seed: 5, music: { mode: 'side' }, category: 'music-only' },
  { id: 'music_only_full', sr: 48000, seconds: 6, seed: 6, music: { mode: 'full' }, category: 'music-only' },
  { id: 'speech_only', sr: 48000, seconds: 6, seed: 7, speech: {}, category: 'speech-only' },
  { id: 'speech_eq_with_music', sr: 48000, seconds: 7, seed: 8, speech: { eq: true }, music: { mode: 'full' }, category: 'speech-eq+music' },
  { id: 'speech_compressed_with_music', sr: 48000, seconds: 7, seed: 9, speech: { compressed: true }, music: { mode: 'full' }, category: 'speech-comp+music' },
  { id: 'speech_noisy_with_music', sr: 48000, seconds: 7, seed: 10, speech: { noisy: 12 }, music: { mode: 'full' }, category: 'speech-noisy+music' },
  { id: 'speech_singing_music', sr: 48000, seconds: 7, seed: 11, speech: { melody: true }, music: { mode: 'full' }, category: 'singing+music' },
  { id: 'speech_quiet_music_loud', sr: 48000, seconds: 7, seed: 12, speech: { rms: 0.04 }, music: { mode: 'full', rms: 0.12 }, category: 'speech-quiet+music-loud' },
  { id: 'speech_loud_music_quiet', sr: 48000, seconds: 7, seed: 13, speech: { rms: 0.11 }, music: { mode: 'full', rms: 0.04 }, category: 'speech-loud+music-quiet' },
  { id: 'speech_music_mono', sr: 48000, seconds: 7, seed: 14, channels: 1, speech: {}, music: { mode: 'full' }, category: 'mono' },
  { id: 'speech_music_44k', sr: 44100, seconds: 7, seed: 15, speech: {}, music: { mode: 'full' }, category: 'resampled' },
  { id: 'speech_pauses_sustained_pad', sr: 48000, seconds: 7, seed: 16, speech: { pauses: true }, music: { mode: 'center' }, category: 'speech-pauses+sustained' }
];

const outDir = process.argv[2] || 'ci/eval/out';
mkdirSync(outDir, { recursive: true });
const index = [];

for (const spec of CASES) {
  const built = makeCase(spec);
  const dir = join(outDir, spec.id);
  mkdirSync(dir, { recursive: true });
  writeWav16(join(dir, 'mix.wav'), built.channels, built.sr, built.mix);
  writeWav16(join(dir, 'speech.wav'), built.channels, built.sr, built.speech);
  writeWav16(join(dir, 'music.wav'), built.channels, built.sr, built.music);
  const meta = {
    id: spec.id,
    category: spec.category,
    sampleRate: built.sr,
    channels: built.channels,
    seconds: built.seconds,
    frames: built.frames,
    hasSpeech: Boolean(spec.speech),
    hasMusic: Boolean(spec.music),
    musicMode: spec.music ? spec.music.mode || 'full' : 'none'
  };
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  index.push(meta);
  console.log('corpus: ' + spec.id + ' (' + spec.category + ')');
}

writeFileSync(join(outDir, 'corpus.json'), JSON.stringify({ cases: index }, null, 2) + '\n');
console.log('corpus: ' + index.length + ' cases -> ' + outDir);

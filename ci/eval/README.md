# ci/eval — real quality evaluation

Generated-on-CI corpus + objective metrics for the Q-DSP chain. See
[docs/13-evaluation.md](../../docs/13-evaluation.md) for the full description.

Pipeline (runs in the `quality` job, no local build):

1. `node ci/eval/corpus.mjs ci/eval/out` — synthesize the corpus with ground-truth
   speech/music stems (deterministic, license-clean).
2. `node ci/eval/separate.mjs build-wasm/safi_dsp.mjs ci/eval/out` — run the
   shipped WASM engine on every mixture, writing `wet.wav`.
3. `python ci/eval/metrics.py ci/eval/out ci/eval/baseline.json` — compute band,
   level, artifact and BSS-Eval-lite metrics; write `metrics.json` + spectrograms;
   enforce the no-regression gate against the committed baseline.

Artifacts: `quality-report` (metrics.json, corpus.json, per-case `mix.wav`,
`wet.wav`, `spectrogram.png`).

Music-preserve path: set `SAFI_MUSIC_PRESERVE=1` for step 2 to exercise the
opt-in music-preservation path. The default gate intentionally still measures
music suppression, so run the preserve report into a separate output directory
and compare it manually against the default report.

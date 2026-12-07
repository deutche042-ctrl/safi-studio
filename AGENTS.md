# AGENTS.md

Safi-Studio: a local-only Chrome/Edge MV3 extension for speech/music separation.
The engine is our own C++20 Q-DSP compiled to WASM SIMD; the shell is plain JS.
Docs are written in Arabic; keep them that way unless asked otherwise.

Remote: https://github.com/deutche042-ctrl/safi-studio (public, default branch `main`).
Every build, test and release runs on GitHub Actions (ubuntu-24.04) via `.github/workflows/ci.yml`.

## Non-negotiable product rules

- **500 MB RAM ceiling** per tier/model, including WASM and buffers. Anything above is out of scope.
- **Fail-open always**: any fault returns the original audio and marks the session `degraded`.
  Never leave the tab silent.
- **Fully local**: no backend, telemetry, remote code or paid API. No `host_permissions`.
- **Licenses**: our code is Apache-2.0. Dependencies/weights only MIT, BSD-2/3, Apache-2.0,
  ISC or MPL-2.0. GPL/AGPL/LGPL/non-commercial are rejected by `ci/check_licenses.py`.
- **Quality is scored /10 only** (no dB in quality docs). Never claim 99.99% or 10/10; 8.5/10 is the cap.
- Never touch the old project at `C:\Users\Mahmoud\Desktop\safi`.

## Build and test

- The repo rule is **CI-only** for engine build/test/benchmark. Do not create `build*` dirs or try
  to compile locally.
- This machine has Node 26 and Python 3.14, but **no cmake, ninja or emcc**. Engine builds are impossible here.
- CI jobs: `native` (Debug + ASan/UBSan + CTest + clang-tidy), `wasm` (Emscripten 5.0.1, Node smoke,
  wasm-opt, 50 MB size budget), `e2e` (Playwright/Chromium under xvfb), `a11y` (axe WCAG 2 A/AA),
  `fuzz` (libFuzzer 60s), `bench` (RTF), `extension` (syntax + Node tests + static gate),
  `package`, `release`, `soak` (workflow_dispatch only), `license` (policy gate + SBOM).
- Exact engine commands live in `engine/README.md`; the CI workflow is the executable source of truth.
- Safe read-only checks that do run here: `node --check`, `node --test extension/tests/`,
  `python ci/check_extension.py`, `python ci/check_licenses.py`. They never replace CI.
- CI uses Node 20; the local Node is 26. Don't rely on Node-26-only behavior.

## Layout

- `engine/` - C++20 Q-DSP core. C ABI in `include/safi_dsp.h`; STFT 1024/hop 256;
  vendored, pinned KISS FFT in `third_party/kissfft`.
- `extension/` - MV3 shell: `background.js` control plane, `offscreen.js` capture,
  `dsp-worker.js`, `worklets/`, `shared/` (protocol, state machine, pipeline, controller,
  memory governor), `_locales/{ar,en}`, RTL popup.
- `e2e/` - Playwright harness (`run.mjs`, `a11y.mjs`, `soak.mjs`); needs Playwright + xvfb.
- `ci/` - Python gates and SBOM (`check_extension.py`, `check_licenses.py`, `sbom.py`, `dependencies.json`).
- `models/` - optional weight registry (currently empty; policy enforced by the license gate).
- `dist/` - CI artifacts, gitignored.

## Gotchas worth knowing before editing

- `extension/engine/` is **not committed**. CI stages `safi_dsp.mjs`/`safi_dsp.wasm` there; without it
  the popup reports "engine not loaded". Never commit `.wasm`.
- `README.md`/`PLAN.md` are stale: README says P1 is in progress, but work is already through P5.
  Trust `git log` and `docs/README.md` over the status text.
- `PLAN.md` and `README.md` link docs `13`-`31` that do not exist in this repo. Only
  `docs/00`-`12`, `docs/README.md`, `docs/adr/`, `docs/research/` and `docs/tasks/` are real.
- `.gitattributes` enforces LF everywhere; don't introduce CRLF.
- Style: `.clang-format` is LLVM, 2 spaces, 100 cols; `.clang-tidy` runs analyzer+bugprone checks;
  CI builds with `-Werror`.
- Engine invariants: `process()` must not allocate; `reset()` clears all state; every non-Q-DSP
  mode must stay bit-exact passthrough.
- i18n: `ar` and `en` key sets must match exactly, popup strings use `data-i18n`, and the static
  gate fails on drift.
- The manifest permission allowlist is fixed (`tabCapture, offscreen, storage, activeTab, tabs,
  scripting`). Adding a permission fails CI.
- Shipped extension JS/HTML/CSS/JSON must contain **no remote URLs**; the static gate scans for them.

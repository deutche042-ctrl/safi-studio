# engine — Safi Q-DSP (C++20 → WASM)

## القاعدة

**لا بناء ولا اختبار محلي.** كل build/test/benchmark على GitHub Actions فقط
(`.github/workflows/ci.yml`). الأوامر أدناه موثّقة للـCI وليست دعوة للتشغيل المحلي.

## المحتوى

```
include/safi_dsp.h    C ABI (create/destroy/reset/set_mode/set_strength/process)
src/dsp.cpp           orchestration + Q-DSP chain + fail-open passthrough
src/kernels.h         median, center mask, side gain, HPSS, Wiener, flux, clip
src/stft.h/.cpp       STFT/iSTFT 1024/256 + overlap-add
src/fft_selftest.cpp  KISS FFT 1024 round-trip diagnostic
tests/test_main.cpp   native unit + reconstruction + separation tests (CTest)
tests/wasm_smoke.mjs  Node smoke test على C ABI
bench/bench_main.cpp  RTF benchmark (budget < 0.5)
third_party/kissfft/  KISS FFT 131.1.0 (BSD-3-Clause، pinned)
```

## P2 scope (Q-DSP MVP)

- STFT 1024/hop 256، sqrt-Hann، 75% overlap، latency ثابتة 1024 frame.
- Center mask (pan/coherence/phase) + side gain بالباند.
- HPSS median (31 frame × 31 bin) + Wiener gate (floor 0.12) + transient override.
- Ducking آمن (0.18 بعد 400ms بدون صوت) + soft limiter (0.89) + dry/wet.
- لا تخصيص ذاكرة في `process()`؛ `reset()` يمسح كل الحالة.
- Q-DSP يحل محل passthrough فقط في `SAFI_MODE_QDSP`؛ أي وضع آخر يظل bit-exact.

## أوامر CI

```bash
# native (Debug + ASan/UBSan)
cmake -S engine -B build-native -G Ninja -DCMAKE_BUILD_TYPE=Debug -DSAFI_SANITIZE=ON
cmake --build build-native --parallel
ctest --test-dir build-native --output-on-failure

# wasm
emcmake cmake -S engine -B build-wasm -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build-wasm --parallel
node engine/tests/wasm_smoke.mjs build-wasm/safi_dsp.mjs
wasm-opt --all-features -O3 build-wasm/safi_dsp.wasm -o build-wasm/safi_dsp.opt.wasm

# bench (native, Release)
cmake -S engine -B build-bench -G Ninja -DCMAKE_BUILD_TYPE=Release -DSAFI_BUILD_TESTS=OFF
cmake --build build-bench --parallel
./build-bench/safi_dsp_bench
```

## ميزانية P2

- WASM heap: 64MB ثابت (`ALLOW_MEMORY_GROWTH=0`)، stack 1MB.
- لا exceptions/RTTI (`-fno-exceptions -fno-rtti`).
- SIMD مفعّل (`-msimd128`).
- Latency: 1024 frame (21.3ms @48k) — داخل سقف 150ms.
- RTF المقاس على CI: 0.081 (سقف T1: <0.5).

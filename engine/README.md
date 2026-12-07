# engine — Safi Q-DSP (C++20 → WASM)

## القاعدة

**لا بناء ولا اختبار محلي.** كل build/test/benchmark على GitHub Actions فقط
(`.github/workflows/ci.yml`). الأوامر أدناه موثّقة للـCI وليست دعوة للتشغيل المحلي.

## المحتوى

```
include/safi_dsp.h    C ABI (create/destroy/reset/set_mode/set_strength/process)
src/dsp.cpp           orchestration + fail-open passthrough (P1)
src/fft_selftest.cpp  KISS FFT 1024 round-trip diagnostic
tests/test_main.cpp   native unit tests (CTest)
tests/wasm_smoke.mjs  Node smoke test على C ABI
third_party/kissfft/  KISS FFT 131.1.0 (BSD-3-Clause، pinned)
```

## P1 scope

- C ABI ثابت (hop 256، interleaved float32، mono/stereo).
- `process()` لا يخصص ذاكرة، ويحوّل non-finite إلى 0، ويعيد الأصل عند أي وضع غير مدعوم.
- FFT 1024 يعمل ومُتحقق منه (selftest + native + WASM).
- Q-DSP kernels تبدأ في P2؛ حتى ذلك الحين `SAFI_MODE_QDSP` = passthrough صريح.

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
wasm-opt --enable-simd -O3 build-wasm/safi_dsp.wasm -o build-wasm/safi_dsp.opt.wasm
```

## ميزانية P1

- WASM heap: 64MB ثابت (`ALLOW_MEMORY_GROWTH=0`)، stack 1MB.
- لا exceptions/RTTI (`-fno-exceptions -fno-rtti`).
- SIMD مفعّل (`-msimd128`).

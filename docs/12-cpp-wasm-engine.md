# 12 — محرك C++/WASM

## القرار

C++20 + Emscripten. السبب: سرعة C، مكتبات DSP، وتحكم كامل. Rust بديل
مقبول، لكن C++ هو اختيار هذا المشروع.

## البنية

```
include/safi_dsp.h      C ABI
src/
  dsp.cpp               orchestration
  fft.cpp               real FFT 1024
  stft.cpp              analysis/synthesis
  spatial.cpp           pan/coherence/phase
  hpss.cpp              median filters
  nmf.cpp               quantized sparse NMF
  wiener.cpp            gate/floor
  transient.cpp         flux/attack
  pitch.cpp             YIN/comb
  duck.cpp              VAD/ducking
  limiter.cpp
  quant.cpp             8-bit log/4-bit dicts
tests/
  test_main.cpp
  golden/
  fuzz/
bench/
```

## C ABI

```c
typedef struct safi_dsp safi_dsp_t;
safi_dsp_t* safi_dsp_create(int32_t sample_rate, int32_t channels);
void        safi_dsp_destroy(safi_dsp_t*);
void        safi_dsp_reset(safi_dsp_t*);
void        safi_dsp_set_mode(safi_dsp_t*, int32_t mode);
void        safi_dsp_set_strength(safi_dsp_t*, float strength);
int32_t     safi_dsp_process(safi_dsp_t*, const float* in, float* out, int32_t frames);
int32_t     safi_dsp_hop_size(void);
```

- interleaved stereo float32.
- hop 512.
- no allocation in process.
- all buffers preallocated.

## الذاكرة

- fixed heap 32–64MB.
- no growth in audio path.
- arenas.
- no `std::vector` push in process.
- `std::array`/raw pointer + size.

## SIMD

- `-msimd128`.
- FFT butterflies.
- median.
- masks.
- NMF.
- `wasm_simd128.h` أو intrinsics.

## Threads

- Worker pool 2–4.
- SharedArrayBuffer.
- single-thread fallback.
- لا pthreads في AudioWorklet.

## البناء

```
emcmake cmake -S . -B build-wasm -DCMAKE_BUILD_TYPE=Release
cmake --build build-wasm
```

- `-O3 -msimd128 -fno-exceptions -fno-rtti`.
- `wasm-opt -O3`.
- artifact.

## الأمان

- RAII.
- no raw new/delete.
- ASan/UBSan native.
- fuzz C ABI.
- clang-tidy.
- no UB.

## الاختبارات

- native unit.
- WASM smoke.
- golden vectors.
- NaN/Inf/denormal.
- random sizes.
- latency impulse.
- mono/stereo.

## CI

- GitHub Actions.
- native + wasm jobs.
- artifacts.
- license/SBOM.

## الأداء

- target: T1 ≤50MB، ≤150ms، ≤10% CPU.
- profile per kernel.
- no allocation.
- no locks in audio.

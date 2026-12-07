#include "safi_dsp.h"

#include <cmath>
#include <cstdlib>

#include "kiss_fftr.h"

namespace {

constexpr int kFftSize = SAFI_FFT_SIZE;

/* Largest absolute error between the round-trip and the input. */
float round_trip_error() {
  kiss_fftr_cfg forward = kiss_fftr_alloc(kFftSize, 0, nullptr, nullptr);
  kiss_fftr_cfg inverse = kiss_fftr_alloc(kFftSize, 1, nullptr, nullptr);
  if (forward == nullptr || inverse == nullptr) {
    kiss_fftr_free(forward);
    kiss_fftr_free(inverse);
    return 1.0f;
  }

  kiss_fft_scalar time_domain[kFftSize];
  kiss_fft_cpx spectrum[kFftSize / 2 + 1];

  constexpr int kBin = 64;
  for (int i = 0; i < kFftSize; ++i) {
    const float phase =
        2.0f * 3.14159265358979323846f * static_cast<float>(kBin) *
        static_cast<float>(i) / static_cast<float>(kFftSize);
    time_domain[i] = 0.5f * std::sin(phase);
  }

  kiss_fftr(forward, time_domain, spectrum);
  kiss_fftri(inverse, spectrum, time_domain);

  float max_error = 0.0f;
  const float scale = 1.0f / static_cast<float>(kFftSize);
  for (int i = 0; i < kFftSize; ++i) {
    const float phase =
        2.0f * 3.14159265358979323846f * static_cast<float>(kBin) *
        static_cast<float>(i) / static_cast<float>(kFftSize);
    const float expected = 0.5f * std::sin(phase);
    const float actual = time_domain[i] * scale;
    const float error = std::fabs(actual - expected);
    if (error > max_error) {
      max_error = error;
    }
  }

  kiss_fftr_free(forward);
  kiss_fftr_free(inverse);
  return max_error;
}

}  // namespace

extern "C" int32_t safi_dsp_fft_selftest(void) {
  return round_trip_error() < 1e-4f ? SAFI_OK : SAFI_E_STATE;
}

#include "safi_dsp.h"

#include <cmath>
#include <cstring>
#include <new>

namespace {

constexpr int32_t kMinSampleRate = 8000;
constexpr int32_t kMaxSampleRate = 192000;
constexpr int32_t kMaxBlockFrames = 65536;
constexpr int32_t kChannelsMono = 1;
constexpr int32_t kChannelsStereo = 2;

bool valid_format(int32_t sample_rate, int32_t channels) noexcept {
  const bool rate_ok =
      sample_rate >= kMinSampleRate && sample_rate <= kMaxSampleRate;
  const bool channels_ok =
      channels == kChannelsMono || channels == kChannelsStereo;
  return rate_ok && channels_ok;
}

float clamp01(float value) noexcept {
  if (value < 0.0f) {
    return 0.0f;
  }
  if (value > 1.0f) {
    return 1.0f;
  }
  return value;
}

/*
 * Fail-open copy. P2 replaces this with the STFT/Q-DSP chain; until then every
 * mode (including unknown ones) must return the original audio unchanged.
 */
void copy_passthrough(const float* in, float* out, size_t samples) noexcept {
  if (in != out) {
    std::memmove(out, in, samples * sizeof(float));
  }
  for (size_t i = 0; i < samples; ++i) {
    if (!std::isfinite(out[i])) {
      out[i] = 0.0f;
    }
  }
}

}  // namespace

struct safi_dsp {
  int32_t sample_rate;
  int32_t channels;
  int32_t mode;
  float strength;
};

extern "C" {

safi_dsp_t* safi_dsp_create(int32_t sample_rate, int32_t channels) {
  if (!valid_format(sample_rate, channels)) {
    return nullptr;
  }
  safi_dsp_t* dsp = new (std::nothrow) safi_dsp{};
  if (dsp == nullptr) {
    return nullptr;
  }
  dsp->sample_rate = sample_rate;
  dsp->channels = channels;
  dsp->mode = SAFI_MODE_PASSTHROUGH;
  dsp->strength = 1.0f;
  return dsp;
}

void safi_dsp_destroy(safi_dsp_t* dsp) { delete dsp; }

void safi_dsp_reset(safi_dsp_t* dsp) {
  if (dsp == nullptr) {
    return;
  }
  /* No stateful kernels yet. STFT overlap-add history is cleared here in P2. */
}

void safi_dsp_set_mode(safi_dsp_t* dsp, int32_t mode) {
  if (dsp == nullptr) {
    return;
  }
  if (mode != SAFI_MODE_PASSTHROUGH && mode != SAFI_MODE_QDSP) {
    mode = SAFI_MODE_PASSTHROUGH;
  }
  dsp->mode = mode;
}

void safi_dsp_set_strength(safi_dsp_t* dsp, float strength) {
  if (dsp == nullptr) {
    return;
  }
  dsp->strength = clamp01(strength);
}

int32_t safi_dsp_process(safi_dsp_t* dsp, const float* in, float* out,
                         int32_t frames) {
  if (dsp == nullptr || in == nullptr || out == nullptr || frames < 0 ||
      frames > kMaxBlockFrames) {
    return SAFI_E_INVALID;
  }
  const size_t samples =
      static_cast<size_t>(frames) * static_cast<size_t>(dsp->channels);
  copy_passthrough(in, out, samples);
  return frames;
}

int32_t safi_dsp_latency_frames(const safi_dsp_t* dsp) {
  if (dsp == nullptr) {
    return SAFI_E_INVALID;
  }
  return 0;
}

int32_t safi_dsp_hop_size(void) { return SAFI_HOP_SIZE; }

}  // extern "C"

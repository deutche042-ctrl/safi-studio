/*
 * libFuzzer harness for the Safi Q-DSP C ABI.
 * Invariants: process() returns the frame count, every output sample is
 * finite, and reset/destroy are safe for any byte stream.
 */
#include "safi_dsp.h"

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace {
constexpr int32_t kMaxFuzzFrames = 1024;
constexpr int32_t kBlock = 128;
}  // namespace

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
  if (data == nullptr || size < 4) {
    return 0;
  }

  const int32_t sample_rate = (data[0] & 1) ? 48000 : 44100;
  const int32_t channels = (data[1] & 1) ? 2 : 1;
  const int32_t mode = (data[2] & 1) ? SAFI_MODE_QDSP : SAFI_MODE_PASSTHROUGH;
  const float strength = static_cast<float>(data[3]) / 255.0f;

  const size_t frame_bytes = sizeof(float) * static_cast<size_t>(channels);
  size_t frames = (size - 4) / frame_bytes;
  if (frames == 0) {
    return 0;
  }
  if (frames > static_cast<size_t>(kMaxFuzzFrames)) {
    frames = static_cast<size_t>(kMaxFuzzFrames);
  }

  float input[kMaxFuzzFrames * 2];
  float output[kMaxFuzzFrames * 2];
  std::memset(input, 0, sizeof(input));
  std::memset(output, 0, sizeof(output));
  std::memcpy(input, data + 4, frames * frame_bytes);

  safi_dsp_t* dsp = safi_dsp_create(sample_rate, channels);
  if (dsp == nullptr) {
    return 0;
  }
  safi_dsp_set_mode(dsp, mode);
  safi_dsp_set_strength(dsp, strength);
  safi_dsp_set_profile(dsp, (data[2] >> 1) & 3);
  safi_dsp_set_ducking(dsp, 0.1f + (static_cast<float>(data[3]) / 255.0f) * 0.9f);
  safi_dsp_set_music_preserve(dsp, static_cast<float>(data[3]) / 255.0f);
  if (!std::isfinite(safi_dsp_debug_presence(dsp)) ||
      !std::isfinite(safi_dsp_debug_makeup(dsp)) ||
      !std::isfinite(safi_dsp_debug_mask(dsp)) ||
      !std::isfinite(safi_dsp_debug_music(dsp))) {
    __builtin_trap();
  }

  const int32_t total = static_cast<int32_t>(frames);
  int32_t offset = 0;
  while (offset < total) {
    int32_t block = total - offset;
    if (block > kBlock) {
      block = kBlock;
    }
    const int32_t processed = safi_dsp_process(
        dsp, input + static_cast<size_t>(offset) * channels,
        output + static_cast<size_t>(offset) * channels, block);
    if (processed != block) {
      __builtin_trap();
    }
    for (int32_t i = 0; i < block * channels; ++i) {
      if (!std::isfinite(output[static_cast<size_t>(offset) * channels + i])) {
        __builtin_trap();
      }
    }
    offset += block;
  }

  safi_dsp_reset(dsp);
  if (safi_dsp_process(dsp, input, output, total > kBlock ? kBlock : total) < 0) {
    __builtin_trap();
  }
  if (safi_dsp_latency_frames(dsp) != SAFI_FFT_SIZE) {
    __builtin_trap();
  }
  if (safi_dsp_hop_size() != SAFI_HOP_SIZE) {
    __builtin_trap();
  }

  safi_dsp_destroy(dsp);
  return 0;
}

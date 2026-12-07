/*
 * Native real-time factor benchmark for the Q-DSP chain.
 * Runs on GitHub Actions only; exits non-zero when the T1 budget is missed.
 */
#include "safi_dsp.h"

#include <chrono>
#include <cmath>
#include <cstdio>
#include <vector>

namespace {

constexpr int kSampleRate = 48000;
constexpr int kSeconds = 10;
constexpr int kBlockFrames = 128;
constexpr float kTwoPi = 6.28318530717958647692f;
constexpr double kRtfBudget = 0.5;

}  // namespace

int main() {
  const int total_frames = kSampleRate * kSeconds;
  std::vector<float> input(static_cast<size_t>(total_frames) * 2);
  std::vector<float> output(static_cast<size_t>(total_frames) * 2, 0.0f);

  for (int i = 0; i < total_frames; ++i) {
    const float t = static_cast<float>(i) / static_cast<float>(kSampleRate);
    const float envelope = 0.5f + 0.5f * std::sin(kTwoPi * 3.0f * t);
    const float center =
        0.30f * envelope * (std::sin(kTwoPi * 440.0f * t) +
                            0.5f * std::sin(kTwoPi * 880.0f * t));
    const float side = 0.30f * std::sin(kTwoPi * 300.0f * t);
    input[2 * i] = center + side;
    input[2 * i + 1] = center - side;
  }

  safi_dsp_t* dsp = safi_dsp_create(kSampleRate, 2);
  if (dsp == nullptr) {
    std::printf("{\"error\":\"create failed\"}\n");
    return 1;
  }
  safi_dsp_set_mode(dsp, SAFI_MODE_QDSP);
  safi_dsp_set_strength(dsp, 1.0f);

  const auto start = std::chrono::steady_clock::now();
  for (int offset = 0; offset < total_frames; offset += kBlockFrames) {
    const int frames =
        (offset + kBlockFrames <= total_frames) ? kBlockFrames
                                                : total_frames - offset;
    safi_dsp_process(dsp, input.data() + static_cast<size_t>(offset) * 2,
                     output.data() + static_cast<size_t>(offset) * 2, frames);
  }
  const auto stop = std::chrono::steady_clock::now();

  const double elapsed =
      std::chrono::duration<double>(stop - start).count();
  const double rtf = elapsed / static_cast<double>(kSeconds);

  bool finite = true;
  float peak = 0.0f;
  for (float value : output) {
    if (!std::isfinite(value)) {
      finite = false;
      break;
    }
    const float magnitude = std::fabs(value);
    if (magnitude > peak) {
      peak = magnitude;
    }
  }

  safi_dsp_destroy(dsp);

  std::printf(
      "{\"rtf\":%.6f,\"elapsed_s\":%.4f,\"audio_s\":%d,\"block_frames\":%d,"
      "\"peak\":%.4f,\"finite\":%s,\"budget_rtf\":%.2f}\n",
      rtf, elapsed, kSeconds, kBlockFrames, peak, finite ? "true" : "false",
      kRtfBudget);

  if (!finite) {
    std::fprintf(stderr, "bench: non-finite output\n");
    return 1;
  }
  if (rtf >= kRtfBudget) {
    std::fprintf(stderr, "bench: RTF %.3f exceeds budget %.3f\n", rtf, kRtfBudget);
    return 1;
  }
  return 0;
}

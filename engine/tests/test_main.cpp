#include "safi_dsp.h"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <limits>
#include <random>
#include <vector>

namespace {

int g_checks = 0;
int g_failures = 0;

void check(bool ok, const char* label) {
  ++g_checks;
  if (ok) {
    std::printf("ok   %s\n", label);
  } else {
    ++g_failures;
    std::printf("FAIL %s\n", label);
  }
}

void test_create_and_destroy() {
  check(safi_dsp_create(0, 2) == nullptr, "create rejects 0 Hz");
  check(safi_dsp_create(7999, 1) == nullptr, "create rejects < 8 kHz");
  check(safi_dsp_create(192001, 1) == nullptr, "create rejects > 192 kHz");
  check(safi_dsp_create(48000, 0) == nullptr, "create rejects 0 channels");
  check(safi_dsp_create(48000, 3) == nullptr, "create rejects 3 channels");

  safi_dsp_t* mono = safi_dsp_create(48000, 1);
  check(mono != nullptr, "create mono 48 kHz");
  safi_dsp_destroy(mono);
  safi_dsp_destroy(nullptr);
  check(true, "destroy is NULL-safe");

  check(safi_dsp_hop_size() == SAFI_HOP_SIZE, "hop size is 256");
  check(safi_dsp_fft_selftest() == SAFI_OK, "KISS FFT round-trip");
}

void test_passthrough_stereo() {
  safi_dsp_t* dsp = safi_dsp_create(48000, 2);
  check(dsp != nullptr, "create stereo 48 kHz");
  if (dsp == nullptr) {
    return;
  }

  constexpr int kFrames = 512;
  std::vector<float> in(kFrames * 2);
  std::vector<float> out(kFrames * 2, 0.0f);
  for (int i = 0; i < kFrames; ++i) {
    in[2 * i] = 0.25f * std::sin(0.01f * static_cast<float>(i));
    in[2 * i + 1] = -0.5f + 1e-4f * static_cast<float>(i);
  }

  check(safi_dsp_process(dsp, in.data(), out.data(), kFrames) == kFrames,
        "process returns frame count");
  check(std::memcmp(in.data(), out.data(), in.size() * sizeof(float)) == 0,
        "passthrough is bit-exact");

  std::vector<float> same(in);
  check(safi_dsp_process(dsp, same.data(), same.data(), kFrames) == kFrames,
        "in-place processing accepted");
  check(std::memcmp(in.data(), same.data(), in.size() * sizeof(float)) == 0,
        "in-place passthrough is bit-exact");

  check(safi_dsp_latency_frames(dsp) == 0, "latency is 0 before STFT");
  safi_dsp_destroy(dsp);
}

void test_modes_and_strength() {
  safi_dsp_t* dsp = safi_dsp_create(44100, 2);
  check(dsp != nullptr, "create stereo 44.1 kHz");
  if (dsp == nullptr) {
    return;
  }

  constexpr int kFrames = 256;
  std::vector<float> in(kFrames * 2, 0.125f);
  std::vector<float> out(kFrames * 2, 0.0f);

  safi_dsp_set_mode(dsp, SAFI_MODE_QDSP);
  safi_dsp_set_strength(dsp, 1.0f);
  check(safi_dsp_process(dsp, in.data(), out.data(), kFrames) == kFrames,
        "QDSP mode processes in P1 shell");
  check(std::memcmp(in.data(), out.data(), in.size() * sizeof(float)) == 0,
        "QDSP mode falls back to passthrough in P1");

  safi_dsp_set_mode(dsp, 999);
  safi_dsp_set_strength(dsp, -5.0f);
  check(safi_dsp_process(dsp, in.data(), out.data(), kFrames) == kFrames,
        "unknown mode falls back to passthrough");
  safi_dsp_set_strength(dsp, 9.0f);
  check(safi_dsp_process(dsp, in.data(), out.data(), kFrames) == kFrames,
        "out-of-range strength is clamped");

  safi_dsp_reset(dsp);
  safi_dsp_reset(nullptr);
  check(safi_dsp_process(dsp, in.data(), out.data(), kFrames) == kFrames,
        "process works after reset");
  safi_dsp_destroy(dsp);
}

void test_invalid_arguments() {
  safi_dsp_t* dsp = safi_dsp_create(48000, 2);
  if (dsp == nullptr) {
    check(false, "create for invalid-argument tests");
    return;
  }

  float sample = 0.0f;
  check(safi_dsp_process(nullptr, &sample, &sample, 1) ==
            SAFI_E_INVALID,
        "process rejects NULL engine");
  check(safi_dsp_process(dsp, nullptr, &sample, 1) == SAFI_E_INVALID,
        "process rejects NULL input");
  check(safi_dsp_process(dsp, &sample, nullptr, 1) == SAFI_E_INVALID,
        "process rejects NULL output");
  check(safi_dsp_process(dsp, &sample, &sample, -1) == SAFI_E_INVALID,
        "process rejects negative frames");
  check(safi_dsp_process(dsp, &sample, &sample, 65537) == SAFI_E_INVALID,
        "process rejects oversized block");
  check(safi_dsp_process(dsp, &sample, &sample, 0) == 0,
        "process accepts zero frames");
  check(safi_dsp_latency_frames(nullptr) == SAFI_E_INVALID,
        "latency rejects NULL engine");

  safi_dsp_destroy(dsp);
}

void test_non_finite_sanitized() {
  safi_dsp_t* dsp = safi_dsp_create(48000, 1);
  if (dsp == nullptr) {
    check(false, "create for non-finite test");
    return;
  }

  const float nan = std::numeric_limits<float>::quiet_NaN();
  const float inf = std::numeric_limits<float>::infinity();
  float in[4] = {nan, inf, -inf, 1.0f};
  float out[4] = {};
  check(safi_dsp_process(dsp, in, out, 4) == 4, "process non-finite input");
  bool all_finite = true;
  for (float value : out) {
    all_finite = all_finite && std::isfinite(value);
  }
  check(all_finite, "non-finite samples become finite");
  check(out[3] == 1.0f, "finite sample survives sanitizing");
  safi_dsp_destroy(dsp);
}

void test_random_blocks() {
  safi_dsp_t* dsp = safi_dsp_create(48000, 2);
  if (dsp == nullptr) {
    check(false, "create for random block test");
    return;
  }

  std::mt19937 rng(12345U);
  std::uniform_real_distribution<float> dist(-1.0f, 1.0f);

  constexpr int kFrames = 128;
  std::vector<float> in(kFrames * 2);
  std::vector<float> out(kFrames * 2);
  bool ok = true;
  for (int block = 0; block < 1000; ++block) {
    for (float& sample : in) {
      sample = dist(rng);
    }
    if (safi_dsp_process(dsp, in.data(), out.data(), kFrames) != kFrames) {
      ok = false;
      break;
    }
    for (float sample : out) {
      if (!std::isfinite(sample)) {
        ok = false;
        break;
      }
    }
    if (!ok) {
      break;
    }
  }
  check(ok, "1000 random blocks stay finite");
  safi_dsp_destroy(dsp);
}

}  // namespace

int main() {
  test_create_and_destroy();
  test_passthrough_stereo();
  test_modes_and_strength();
  test_invalid_arguments();
  test_non_finite_sanitized();
  test_random_blocks();

  std::printf("\n%d checks, %d failures\n", g_checks, g_failures);
  return g_failures == 0 ? 0 : 1;
}

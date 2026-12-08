#include "safi_dsp.h"

#include "kernels.h"
#include "stft.h"

#include <algorithm>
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

constexpr float kTwoPi = 6.28318530717958647692f;

std::vector<float> run_engine(const std::vector<float>& input, int sample_rate,
                              int channels, float strength, int block,
                              int32_t profile = SAFI_PROFILE_BALANCED,
                              float ducking = 1.0f,
                              float music_preserve = 0.0f) {
  std::vector<float> output(input.size(), 0.0f);
  safi_dsp_t* dsp = safi_dsp_create(sample_rate, channels);
  if (dsp == nullptr) {
    return output;
  }
  safi_dsp_set_mode(dsp, SAFI_MODE_QDSP);
  safi_dsp_set_strength(dsp, strength);
  safi_dsp_set_profile(dsp, profile);
  safi_dsp_set_ducking(dsp, ducking);
  safi_dsp_set_music_preserve(dsp, music_preserve);
  const int total_frames = static_cast<int>(input.size() / channels);
  for (int offset = 0; offset < total_frames; offset += block) {
    const int frames =
        (offset + block <= total_frames) ? block : total_frames - offset;
    safi_dsp_process(dsp, input.data() + static_cast<size_t>(offset) * channels,
                     output.data() + static_cast<size_t>(offset) * channels,
                     frames);
  }
  safi_dsp_destroy(dsp);
  return output;
}

float channel_rms(const std::vector<float>& data, int channels, int channel,
                  size_t start_frame, size_t end_frame) {
  double sum = 0.0;
  size_t count = 0;
  for (size_t i = start_frame; i < end_frame; ++i) {
    const double value = data[i * static_cast<size_t>(channels) + channel];
    sum += value * value;
    ++count;
  }
  return count == 0
             ? 0.0f
             : static_cast<float>(std::sqrt(sum / static_cast<double>(count)));
}

/* Goertzel amplitude of a single bin over a window. */
float tone_amplitude(const std::vector<float>& data, int channels, int channel,
                     int sample_rate, float hz, size_t start, size_t end) {
  const double w = 2.0 * 3.14159265358979323846 * hz / sample_rate;
  const double coeff = 2.0 * std::cos(w);
  double s1 = 0.0;
  double s2 = 0.0;
  size_t count = 0;
  for (size_t i = start; i < end; ++i) {
    const double x = data[i * static_cast<size_t>(channels) + channel];
    const double s0 = x + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
    ++count;
  }
  if (count == 0) {
    return 0.0f;
  }
  const double power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return static_cast<float>(2.0 * std::sqrt(power > 0.0 ? power : 0.0) /
                            static_cast<double>(count));
}

bool all_finite(const std::vector<float>& data) {
  for (float value : data) {
    if (!std::isfinite(value)) {
      return false;
    }
  }
  return true;
}

/* Speech-like gate: short bursts with pauses (~36% duty). The long-term
 * per-bin median (the music-bed estimate) stays low for intermittent speech,
 * unlike a continuous tone. */
float speech_gate(int sample_rate, int frame) {
  const float period = 0.5f;
  const float on = 0.18f;
  const float ramp = 0.02f;
  const float t = std::fmod(static_cast<float>(frame) /
                                static_cast<float>(sample_rate),
                            period);
  if (t < ramp) {
    return t / ramp;
  }
  if (t < on) {
    return 1.0f;
  }
  if (t < on + ramp) {
    return (on + ramp - t) / ramp;
  }
  return 0.0f;
}

void test_create_and_destroy() {
  check(safi_dsp_create(0, 2) == nullptr, "create rejects 0 Hz");
  check(safi_dsp_create(7999, 1) == nullptr, "create rejects < 8 kHz");
  check(safi_dsp_create(192001, 1) == nullptr, "create rejects > 192 kHz");
  check(safi_dsp_create(48000, 0) == nullptr, "create rejects 0 channels");
  check(safi_dsp_create(48000, 3) == nullptr, "create rejects 3 channels");

  safi_dsp_t* dsp = safi_dsp_create(48000, 2);
  check(dsp != nullptr, "create stereo 48 kHz");
  check(safi_dsp_hop_size() == SAFI_HOP_SIZE, "hop size is 256");
  check(safi_dsp_latency_frames(dsp) == SAFI_FFT_SIZE, "latency is 1024 frames");
  check(safi_dsp_fft_selftest() == SAFI_OK, "KISS FFT round-trip");
  safi_dsp_destroy(dsp);
  safi_dsp_destroy(nullptr);
  check(true, "destroy is NULL-safe");
}

void test_passthrough() {
  safi_dsp_t* dsp = safi_dsp_create(48000, 2);
  if (dsp == nullptr) {
    check(false, "create for passthrough test");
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
        "passthrough returns frame count");
  check(std::memcmp(in.data(), out.data(), in.size() * sizeof(float)) == 0,
        "passthrough is bit-exact");

  std::vector<float> same(in);
  check(safi_dsp_process(dsp, same.data(), same.data(), kFrames) == kFrames,
        "in-place passthrough accepted");
  check(std::memcmp(in.data(), same.data(), in.size() * sizeof(float)) == 0,
        "in-place passthrough is bit-exact");
  safi_dsp_destroy(dsp);
}

void test_invalid_arguments() {
  safi_dsp_t* dsp = safi_dsp_create(48000, 2);
  if (dsp == nullptr) {
    check(false, "create for invalid-argument tests");
    return;
  }

  float sample = 0.0f;
  check(safi_dsp_process(nullptr, &sample, &sample, 1) == SAFI_E_INVALID,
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
  const float nan = std::numeric_limits<float>::quiet_NaN();
  const float inf = std::numeric_limits<float>::infinity();
  float in[4] = {nan, inf, -inf, 1.0f};
  float out[4] = {};

  safi_dsp_t* dsp = safi_dsp_create(48000, 1);
  if (dsp == nullptr) {
    check(false, "create for non-finite test");
    return;
  }
  check(safi_dsp_process(dsp, in, out, 4) == 4,
        "passthrough handles non-finite input");
  check(std::isfinite(out[0]) && std::isfinite(out[1]) && std::isfinite(out[2]) &&
            out[3] == 1.0f,
        "passthrough sanitizes non-finite samples");
  safi_dsp_destroy(dsp);

  std::vector<float> block(4096, nan);
  const std::vector<float> processed = run_engine(block, 48000, 1, 1.0f, 128);
  check(all_finite(processed), "QDSP output stays finite on NaN input");
}

void test_kernels() {
  const float values[5] = {-5.0f, 1.0f, 2.0f, 3.0f, 4.0f};
  check(safi::median_values(values, 5) == 2.0f, "median of 5 values");
  check(safi::median_values(values, 0) == 0.0f, "median of empty span");

  std::mt19937 median_rng(4242U);
  std::uniform_real_distribution<float> median_dist(-10.0f, 10.0f);
  bool medians_ok = true;
  for (int trial = 0; trial < 500; ++trial) {
    const int n = 1 + (trial % safi::kMedianSpan);
    float sample[safi::kMedianSpan];
    std::vector<float> sorted(static_cast<size_t>(n));
    for (int i = 0; i < n; ++i) {
      sample[i] = median_dist(median_rng);
      sorted[static_cast<size_t>(i)] = sample[i];
    }
    std::sort(sorted.begin(), sorted.end());
    if (safi::median_values(sample, n) != sorted[static_cast<size_t>(n / 2)]) {
      medians_ok = false;
      break;
    }
  }
  check(medians_ok, "quickselect median matches sorted reference");

  check(safi::center_mask(0.0f, 1.0f, 1.0f) > 0.99f,
        "center mask passes centered bins");
  check(safi::center_mask(1.0f, 1.0f, 1.0f) < 0.01f,
        "center mask rejects hard-panned bins");
  check(safi::center_mask(0.0f, 0.0f, 0.0f) < 0.01f,
        "center mask rejects incoherent bins");

  check(std::fabs(safi::side_gain(100.0f) - 0.55f) < 1e-4f, "side gain low band");
  check(std::fabs(safi::side_gain(1000.0f) - 0.12f) < 1e-4f, "side gain speech band");
  check(std::fabs(safi::side_gain(7000.0f) - 0.40f) < 1e-4f,
        "side gain presence band");
  check(std::fabs(safi::side_gain(12000.0f) - 0.80f) < 1e-4f, "side gain air band");

  check(safi::soft_clip(0.5f) == 0.5f, "soft clip leaves low levels");
  check(safi::soft_clip(10.0f) <= 0.89f && safi::soft_clip(10.0f) > 0.7f,
        "soft clip bounds loud levels");
  check(safi::soft_clip(-10.0f) == -safi::soft_clip(10.0f), "soft clip is symmetric");

  check(safi::hpss_mask(1.0f, 0.0f) > 0.99f, "HPSS keeps harmonic content");
  check(safi::hpss_mask(0.0f, 1.0f) < 0.01f, "HPSS rejects percussive content");

  check(safi::wiener_gain(10.0f, 1.0f, 0.12f) > 0.98f, "Wiener opens above noise");
  check(std::fabs(safi::wiener_gain(0.1f, 1.0f, 0.12f) - 0.12f) < 1e-4f,
        "Wiener floor holds below noise");

  float previous[4] = {1.0f, 1.0f, 1.0f, 1.0f};
  float current[4] = {1.0f, 1.0f, 1.0f, 1.0f};
  check(safi::spectral_flux(previous, current, 4, 4.0f) == 0.0f,
        "spectral flux is zero when steady");
}

void test_music_kernels() {
  const float values[5] = {9.0f, 3.0f, 1.0f, 4.0f, 2.0f};
  check(std::fabs(safi::median_n(values, 5) - 3.0f) < 1e-6f,
        "median_n matches the sorted reference");
  const float single[1] = {7.0f};
  check(safi::median_n(single, 1) == 7.0f, "median_n of one value");
  check(safi::median_n(values, 0) == 0.0f, "median_n of an empty span");
  check(std::fabs(safi::percentile_n(values, 5, 0.0f) - 1.0f) < 1e-6f,
        "percentile_n low end");
  check(std::fabs(safi::percentile_n(values, 5, 1.0f) - 9.0f) < 1e-6f,
        "percentile_n high end");

  check(safi::music_probability(0.0f, 1.0f, 0.6f, 0.5f, 0.9f) > 0.8f,
        "music probability is high for a stationary wide harmonic bed");
  check(safi::music_probability(0.5f, 0.0f, 0.0f, 0.0f, 0.2f) < 0.3f,
        "music probability is low for modulated speech");

  check(safi::music_weight(60.0f, 1.0f) > 0.8f, "music weight is high in the bass");
  check(safi::music_weight(5000.0f, 1.0f) < 0.5f,
        "music weight is held back over consonants");
  check(safi::music_weight(24000.0f, 1.0f) < 0.25f,
        "music weight is small in the air band");
  check(safi::music_weight(60.0f, 5.0f) <= 0.98f,
        "music weight stays bounded when scaled");

  check(safi::music_gamma(60.0f, 1.0f) > 3.0f,
        "music gamma is strong in the bass");
  check(safi::music_gamma(5000.0f, 1.0f) < 2.5f,
        "music gamma is gentler over consonants");
  check(safi::music_gamma(5000.0f, 4.0f) <= 8.0f,
        "music gamma stays bounded when scaled");
  check(safi::percussive_weight(100.0f) > 0.9f,
        "percussive weight is high for drums");
  check(safi::percussive_weight(24000.0f) < 0.3f,
        "percussive weight is low in the air band");
  check(safi::speech_protect_weight(1000.0f) > 0.6f,
        "speech protect is high in the vowel band");
  check(safi::speech_protect_weight(60.0f) < 0.2f,
        "speech protect is low in the bass");
  check(safi::speech_protect_weight(16000.0f) < 0.3f,
        "speech protect is low in the air band");
}

void test_stft_reconstruction() {
  constexpr int kHop = safi::kHopSize;
  constexpr int kHops = 32;
  constexpr int kPreRoll = 3 * kHop;

  safi::Stft stft;
  if (!stft.init(2)) {
    check(false, "Stft init");
    return;
  }

  std::vector<float> input(static_cast<size_t>(kPreRoll + kHops * kHop) * 2, 0.0f);
  for (size_t i = 0; i < input.size() / 2; ++i) {
    if (i >= static_cast<size_t>(kPreRoll)) {
      const float t = static_cast<float>(i - kPreRoll) / 48000.0f;
      const float value = 0.5f * std::sin(kTwoPi * 440.0f * t);
      input[2 * i] = value;
      input[2 * i + 1] = value;
    }
  }

  std::vector<float> output(static_cast<size_t>(kHops * kHop) * 2, 0.0f);
  kiss_fft_cpx spectrum[safi::kBins];
  for (int hop = 0; hop < kHops; ++hop) {
    stft.push_hop(input.data() + static_cast<size_t>(hop * kHop) * 2);
    for (int c = 0; c < 2; ++c) {
      stft.analyze(c, spectrum);
      stft.synthesize(c, spectrum);
    }
    for (int i = 0; i < kHop; ++i) {
      for (int c = 0; c < 2; ++c) {
        output[static_cast<size_t>(hop * kHop + i) * 2 + c] = stft.hop_output(c)[i];
      }
    }
  }

  float max_error = 0.0f;
  for (int hop = 4; hop < kHops; ++hop) {
    for (int i = 0; i < kHop; ++i) {
      for (int c = 0; c < 2; ++c) {
        const size_t out_index = static_cast<size_t>(hop * kHop + i) * 2 + c;
        const size_t in_index = static_cast<size_t>((hop - 3) * kHop + i) * 2 + c;
        const float error = std::fabs(output[out_index] - input[in_index]);
        if (error > max_error) {
          max_error = error;
        }
      }
    }
  }
  check(max_error < 1e-3f, "STFT/iSTFT overlap-add reconstructs input");
}

void test_latency() {
  constexpr int kSampleRate = 48000;
  constexpr int kFrames = kSampleRate * 2;
  std::vector<float> input(static_cast<size_t>(kFrames) * 2, 0.0f);
  for (int i = 256; i < 8192; ++i) {
    const float value =
        0.5f * std::sin(kTwoPi * 440.0f * static_cast<float>(i) /
                        static_cast<float>(kSampleRate));
    input[2 * i] = value;
    input[2 * i + 1] = value;
  }

  const std::vector<float> output = run_engine(input, kSampleRate, 2, 1.0f, 128);
  int onset = -1;
  for (int i = 1200; i < kFrames; ++i) {
    if (std::fabs(output[2 * i]) > 0.01f) {
      onset = i;
      break;
    }
  }
  check(onset >= 1200 && onset <= 1450, "onset lands at 1024 frames of latency");
}

void test_separation() {
  constexpr int kSampleRate = 48000;
  constexpr int kFrames = kSampleRate * 2;
  std::vector<float> input(static_cast<size_t>(kFrames) * 2, 0.0f);
  std::vector<float> center_input(static_cast<size_t>(kFrames), 0.0f);
  std::vector<float> side_input(static_cast<size_t>(kFrames), 0.0f);

  for (int i = 0; i < kFrames; ++i) {
    const float t = static_cast<float>(i) / static_cast<float>(kSampleRate);
    const float gate = speech_gate(kSampleRate, i);
    const float center =
        0.35f * gate * (std::sin(kTwoPi * 440.0f * t) +
                            0.5f * std::sin(kTwoPi * 880.0f * t));
    const float side = 0.35f * std::sin(kTwoPi * 300.0f * t);
    center_input[i] = center;
    side_input[i] = side;
    input[2 * i] = center + side;
    input[2 * i + 1] = center - side;
  }

  const std::vector<float> output = run_engine(input, kSampleRate, 2, 1.0f, 128);
  const size_t start = static_cast<size_t>(kSampleRate);
  const size_t end = static_cast<size_t>(kFrames);

  double mid_in = 0.0;
  double mid_out = 0.0;
  double side_in = 0.0;
  double side_out = 0.0;
  size_t count = 0;
  for (size_t i = start; i < end; ++i) {
    const double left = output[2 * i];
    const double right = output[2 * i + 1];
    const double mid = 0.5 * (left + right);
    const double side = 0.5 * (left - right);
    mid_in += center_input[i] * center_input[i];
    side_in += side_input[i] * side_input[i];
    mid_out += mid * mid;
    side_out += side * side;
    ++count;
  }
  const float mid_in_rms = static_cast<float>(std::sqrt(mid_in / count));
  const float mid_out_rms = static_cast<float>(std::sqrt(mid_out / count));
  const float side_in_rms = static_cast<float>(std::sqrt(side_in / count));
  const float side_out_rms = static_cast<float>(std::sqrt(side_out / count));

  std::printf("     separation: mid %.4f -> %.4f, side %.4f -> %.4f\n",
              mid_in_rms, mid_out_rms, side_in_rms, side_out_rms);
  check(side_out_rms < 0.25f * side_in_rms, "side music is strongly attenuated");
  check(mid_out_rms > 0.30f * mid_in_rms, "center speech is preserved");
  check(all_finite(output), "separation output is finite");
}

void test_mono_and_strength() {
  constexpr int kSampleRate = 48000;
  constexpr int kFrames = kSampleRate;
  std::vector<float> input(static_cast<size_t>(kFrames));
  for (int i = 0; i < kFrames; ++i) {
    input[i] = 0.4f * std::sin(kTwoPi * 1000.0f * static_cast<float>(i) /
                               static_cast<float>(kSampleRate));
  }

  const std::vector<float> mono = run_engine(input, kSampleRate, 1, 1.0f, 128);
  check(all_finite(mono), "mono Q-DSP output is finite");
  const float mono_rms =
      channel_rms(mono, 1, 0, 4096, static_cast<size_t>(kFrames));
  check(mono_rms > 0.01f, "mono Q-DSP keeps signal");

  const std::vector<float> dry = run_engine(input, kSampleRate, 1, 0.0f, 128);
  float max_error = 0.0f;
  for (int i = safi::kLatencyFrames + 2048; i < kFrames; ++i) {
    const float error = std::fabs(dry[i] - input[i - safi::kLatencyFrames]);
    if (error > max_error) {
      max_error = error;
    }
  }
  check(max_error < 5e-3f, "strength 0 follows the latency-aligned dry path");
}

void test_profiles_and_loudness() {
  constexpr int kSampleRate = 48000;
  constexpr int kFrames = kSampleRate * 2;
  std::vector<float> input(static_cast<size_t>(kFrames) * 2, 0.0f);
  std::vector<float> center_input(static_cast<size_t>(kFrames), 0.0f);
  std::vector<float> side_input(static_cast<size_t>(kFrames), 0.0f);

  for (int i = 0; i < kFrames; ++i) {
    const float t = static_cast<float>(i) / static_cast<float>(kSampleRate);
    const float gate = speech_gate(kSampleRate, i);
    const float center =
        0.35f * gate * (std::sin(kTwoPi * 440.0f * t) +
                            0.5f * std::sin(kTwoPi * 880.0f * t));
    const float side = 0.35f * std::sin(kTwoPi * 300.0f * t);
    center_input[i] = center;
    side_input[i] = side;
    input[2 * i] = center + side;
    input[2 * i + 1] = center - side;
  }

  const auto measure = [&](const std::vector<float>& output, float& mid, float& side) {
    double mid_sum = 0.0;
    double side_sum = 0.0;
    size_t count = 0;
    for (size_t i = static_cast<size_t>(kSampleRate); i < static_cast<size_t>(kFrames); ++i) {
      const double m = 0.5 * (output[2 * i] + output[2 * i + 1]);
      const double s = 0.5 * (output[2 * i] - output[2 * i + 1]);
      mid_sum += m * m;
      side_sum += s * s;
      ++count;
    }
    mid = static_cast<float>(std::sqrt(mid_sum / count));
    side = static_cast<float>(std::sqrt(side_sum / count));
  };

  double mid_in_sum = 0.0;
  double side_in_sum = 0.0;
  for (size_t i = static_cast<size_t>(kSampleRate); i < static_cast<size_t>(kFrames); ++i) {
    mid_in_sum += static_cast<double>(center_input[i]) * center_input[i];
    side_in_sum += static_cast<double>(side_input[i]) * side_input[i];
  }
  const float mid_in = static_cast<float>(std::sqrt(mid_in_sum / kSampleRate));
  const float side_in = static_cast<float>(std::sqrt(side_in_sum / kSampleRate));

  const std::vector<float> balanced =
      run_engine(input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 1.0f);
  const std::vector<float> strong =
      run_engine(input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_STRONG_MUSIC, 1.0f);
  const std::vector<float> natural =
      run_engine(input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_NATURAL, 1.0f);

  float balanced_mid = 0.0f;
  float balanced_side = 0.0f;
  float strong_mid = 0.0f;
  float strong_side = 0.0f;
  float natural_mid = 0.0f;
  float natural_side = 0.0f;
  measure(balanced, balanced_mid, balanced_side);
  measure(strong, strong_mid, strong_side);
  measure(natural, natural_mid, natural_side);

  std::printf(
      "     profiles: mid in %.4f -> balanced %.4f / strong %.4f / natural %.4f\n",
      mid_in, balanced_mid, strong_mid, natural_mid);
  std::printf(
      "     profiles: side in %.4f -> balanced %.4f / strong %.4f / natural %.4f\n",
      side_in, balanced_side, strong_side, natural_side);

  check(balanced_mid > 0.6f * mid_in, "balanced keeps the voice level");
  check(balanced_mid < 2.5f * mid_in, "balanced does not over-boost the voice");
  check(balanced_side < 0.4f * side_in, "balanced attenuates side music");
  check(natural_mid >= balanced_mid * 0.95f, "natural keeps at least as much voice");
  check(strong_side <= balanced_side * 1.05f, "strong removes at least as much side");
  check(natural_side >= strong_side, "natural keeps more side ambience");
}

void test_am_tone_loudness() {
  constexpr int kSampleRate = 48000;
  constexpr int kFrames = kSampleRate * 2;
  std::vector<float> input(static_cast<size_t>(kFrames) * 2, 0.0f);
  std::vector<float> center_input(static_cast<size_t>(kFrames), 0.0f);
  for (int i = 0; i < kFrames; ++i) {
    const float t = static_cast<float>(i) / static_cast<float>(kSampleRate);
    const float gate = speech_gate(kSampleRate, i);
    const float center = 0.5f * gate * std::sin(kTwoPi * 440.0f * t);
    const float side = 0.35f * std::sin(kTwoPi * 300.0f * t);
    center_input[i] = center;
    input[2 * i] = center + side;
    input[2 * i + 1] = center - side;
  }

  const auto mid_rms = [&](const std::vector<float>& output) {
    double sum = 0.0;
    size_t count = 0;
    for (size_t i = static_cast<size_t>(kSampleRate); i < static_cast<size_t>(kFrames); ++i) {
      const double mid = 0.5 * (output[2 * i] + output[2 * i + 1]);
      sum += mid * mid;
      ++count;
    }
    return static_cast<float>(std::sqrt(sum / count));
  };

  const std::vector<float> ducked =
      run_engine(input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 0.55f);
  const std::vector<float> open =
      run_engine(input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 1.0f);
  double mid_in_sum = 0.0;
  for (size_t i = static_cast<size_t>(kSampleRate); i < static_cast<size_t>(kFrames); ++i) {
    mid_in_sum += static_cast<double>(center_input[i]) * center_input[i];
  }
  const float mid_in = static_cast<float>(std::sqrt(mid_in_sum / kSampleRate));
  const float ducked_rms = mid_rms(ducked);
  const float open_rms = mid_rms(open);
  std::printf("     am tone: mid %.4f -> ducked %.4f / open %.4f\n",
              mid_in, ducked_rms, open_rms);
  check(ducked_rms > 0.5f * mid_in, "AM tone keeps its voice level under ducking");
  check(ducked_rms > 0.9f * open_rms && ducked_rms < 1.1f * open_rms,
        "ducking stays off while a voice-like signal is present");
}

void test_stationary_music_suppressed() {
  constexpr int kSampleRate = 48000;
  constexpr int kFrames = kSampleRate * 2;
  std::vector<float> input(static_cast<size_t>(kFrames) * 2, 0.0f);
  for (int i = 0; i < kFrames; ++i) {
    const float value =
        0.45f * std::sin(kTwoPi * 440.0f * static_cast<float>(i) /
                         static_cast<float>(kSampleRate));
    input[2 * i] = value;
    input[2 * i + 1] = value;
  }

  const auto tail_rms = [&](const std::vector<float>& output) {
    double sum = 0.0;
    size_t count = 0;
    for (size_t i = static_cast<size_t>(kSampleRate); i < static_cast<size_t>(kFrames); ++i) {
      const double value = output[2 * i];
      sum += value * value;
      ++count;
    }
    return static_cast<float>(std::sqrt(sum / count));
  };

  const float input_rms = 0.45f / std::sqrt(2.0f);
  const std::vector<float> balanced =
      run_engine(input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 1.0f);
  const std::vector<float> strong =
      run_engine(input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_STRONG_MUSIC, 1.0f);
  const float balanced_rms = tail_rms(balanced);
  const float strong_rms = tail_rms(strong);

  std::printf("     stationary: in %.4f -> balanced %.4f / strong %.4f\n",
              input_rms, balanced_rms, strong_rms);
  check(balanced_rms < 0.5f * input_rms, "balanced strongly attenuates stationary center music");
  check(strong_rms < 0.3f * input_rms, "strong profile suppresses stationary center music");
  check(strong_rms < 0.8f * balanced_rms, "strong rejects more than balanced");
}

void test_ducking_switch() {
  constexpr int kSampleRate = 48000;
  constexpr int kFrames = kSampleRate * 2;
  std::vector<float> input(static_cast<size_t>(kFrames) * 2, 0.0f);
  for (int i = 0; i < kFrames; ++i) {
    const float value =
        0.35f * std::sin(kTwoPi * 300.0f * static_cast<float>(i) /
                         static_cast<float>(kSampleRate));
    input[2 * i] = value;
    input[2 * i + 1] = -value;
  }

  const auto tail_rms = [&](const std::vector<float>& output) {
    double sum = 0.0;
    size_t count = 0;
    for (size_t i = static_cast<size_t>(kSampleRate); i < static_cast<size_t>(kFrames); ++i) {
      const double value = output[2 * i];
      sum += value * value;
      ++count;
    }
    return static_cast<float>(std::sqrt(sum / count));
  };

  const std::vector<float> ducked =
      run_engine(input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 0.55f);
  const std::vector<float> open =
      run_engine(input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 1.0f);
  const float ducked_rms = tail_rms(ducked);
  const float open_rms = tail_rms(open);

  std::printf("     ducking: off %.4f -> on %.4f\n", open_rms, ducked_rms);
  check(ducked_rms < open_rms * 0.9f, "ducking lowers music when no voice is present");
}

void test_music_preserve() {
  constexpr int kSampleRate = 48000;
  constexpr int kFrames = kSampleRate * 2;
  std::vector<float> input(static_cast<size_t>(kFrames) * 2, 0.0f);
  for (int i = 0; i < kFrames; ++i) {
    const float value =
        0.45f * std::sin(kTwoPi * 440.0f * static_cast<float>(i) /
                        static_cast<float>(kSampleRate));
    input[2 * i] = value;
    input[2 * i + 1] = value;
  }

  const auto tail_rms = [&](const std::vector<float>& output) {
    double sum = 0.0;
    size_t count = 0;
    for (size_t i = static_cast<size_t>(kSampleRate);
         i < static_cast<size_t>(kFrames); ++i) {
      const double value = output[2 * i];
      sum += value * value;
      ++count;
    }
    return static_cast<float>(std::sqrt(sum / count));
  };

  const float input_rms = 0.45f / std::sqrt(2.0f);
  const std::vector<float> legacy = run_engine(
      input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 1.0f, 0.0f);
  const std::vector<float> preserved = run_engine(
      input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 1.0f, 1.0f);
  const float legacy_rms = tail_rms(legacy);
  const float preserved_rms = tail_rms(preserved);

  std::printf("     preserve: in %.4f -> legacy %.4f / preserve %.4f\n",
              input_rms, legacy_rms, preserved_rms);
  check(legacy_rms < 0.5f * input_rms,
        "music preserve off keeps the legacy suppression");
  check(preserved_rms > 0.7f * input_rms,
        "music preserve keeps stationary music near input level");
  check(preserved_rms > 2.0f * legacy_rms,
        "music preserve recovers substantially more level");

  const std::vector<float> ducked_legacy = run_engine(
      input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 0.3f, 0.0f);
  const std::vector<float> ducked_preserved = run_engine(
      input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 0.3f, 1.0f);
  check(tail_rms(ducked_preserved) > 1.5f * tail_rms(ducked_legacy),
        "music preserve keeps ducking from pulling the music bed");

  const std::vector<float> first = run_engine(
      input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 1.0f, 0.8f);
  const std::vector<float> second = run_engine(
      input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 1.0f, 0.8f);
  check(std::memcmp(first.data(), second.data(),
                    first.size() * sizeof(float)) == 0,
        "music preserve path is deterministic");

  safi_dsp_t* dsp = safi_dsp_create(kSampleRate, 2);
  if (dsp == nullptr) {
    check(false, "create for music preserve reset test");
    return;
  }
  safi_dsp_set_mode(dsp, SAFI_MODE_QDSP);
  safi_dsp_set_music_preserve(dsp, 1.0f);
  std::vector<float> buffer(input.begin(), input.begin() + 4096 * 2);
  std::vector<float> out(4096 * 2, 0.0f);
  safi_dsp_process(dsp, buffer.data(), out.data(), 4096);
  const float debug_music = safi_dsp_debug_music(dsp);
  check(debug_music >= 0.0f && debug_music <= 1.0f,
        "music debug value is bounded");
  safi_dsp_reset(dsp);
  std::vector<float> silence(4096 * 2, 0.0f);
  std::vector<float> after(4096 * 2, 1.0f);
  check(safi_dsp_process(dsp, silence.data(), after.data(), 4096) == 4096,
        "music preserve processes after reset");
  float peak = 0.0f;
  for (float value : after) {
    peak = std::fmax(peak, std::fabs(value));
  }
  check(peak < 1e-6f, "reset clears music preserve state");
  safi_dsp_destroy(dsp);
}

void test_sparse_side_music() {
  constexpr int kSampleRate = 48000;
  constexpr int kFrames = kSampleRate * 2;
  std::vector<float> input(static_cast<size_t>(kFrames) * 2, 0.0f);
  for (int i = 0; i < kFrames; ++i) {
    const float t = static_cast<float>(i) / static_cast<float>(kSampleRate);
    const float phase = std::fmod(t, 0.5f);
    const float env = phase < 0.08f ? 1.0f - phase / 0.08f : 0.0f;
    const float value = 0.4f * env * std::sin(kTwoPi * 330.0f * t);
    input[2 * i] = value;
    input[2 * i + 1] = -value;
  }

  const std::vector<float> output =
      run_engine(input, kSampleRate, 2, 1.0f, 128);
  const size_t start = static_cast<size_t>(kSampleRate);
  const size_t end = static_cast<size_t>(kFrames);
  const float in_rms = channel_rms(input, 2, 0, start, end);
  const float out_rms = channel_rms(output, 2, 0, start, end);
  std::printf("     sparse side: in %.4f -> out %.4f\n", in_rms, out_rms);
  check(out_rms < 0.5f * in_rms,
        "sparse side music is suppressed by at least 6 dB");
}

void test_band_separation() {
  constexpr int kSampleRate = 48000;
  constexpr int kFrames = kSampleRate * 2;
  std::vector<float> input(static_cast<size_t>(kFrames) * 2, 0.0f);

  for (int i = 0; i < kFrames; ++i) {
    const float t = static_cast<float>(i) / static_cast<float>(kSampleRate);
    const float gate = speech_gate(kSampleRate, i);
    const float speech = 0.30f * gate * std::sin(kTwoPi * 440.0f * t);
    const float music = 0.25f * std::sin(kTwoPi * 880.0f * t);
    const float side = 0.30f * std::sin(kTwoPi * 300.0f * t);
    input[2 * i] = speech + music + side;
    input[2 * i + 1] = speech + music - side;
  }

  const std::vector<float> output =
      run_engine(input, kSampleRate, 2, 1.0f, 128, SAFI_PROFILE_BALANCED, 1.0f);
  const size_t start = static_cast<size_t>(kSampleRate);
  const size_t end = static_cast<size_t>(kFrames);

  const float in440 = tone_amplitude(input, 2, 0, kSampleRate, 440.0f, start, end);
  const float in880 = tone_amplitude(input, 2, 0, kSampleRate, 880.0f, start, end);
  const float out440 = tone_amplitude(output, 2, 0, kSampleRate, 440.0f, start, end);
  const float out880 = tone_amplitude(output, 2, 0, kSampleRate, 880.0f, start, end);

  std::printf("     bands: speech 440 %.4f -> %.4f, music 880 %.4f -> %.4f\n",
              in440, out440, in880, out880);

  check(out440 > 0.5f * in440, "speech band survives the mask");
  check(out880 < 0.6f * in880, "co-present center music band is attenuated");
  if (in440 > 1e-6f && out440 > 1e-6f) {
    check(out880 / out440 < 0.7f * (in880 / in440),
          "speech-to-music contrast improves");
  } else {
    check(false, "speech-to-music contrast measurable");
  }
}

void test_nonfinite_setters() {
  safi_dsp_t* dsp = safi_dsp_create(48000, 2);
  if (dsp == nullptr) {
    check(false, "create for non-finite setter test");
    return;
  }
  safi_dsp_set_mode(dsp, SAFI_MODE_QDSP);
  safi_dsp_set_ducking(dsp, std::numeric_limits<float>::quiet_NaN());
  safi_dsp_set_music_preserve(dsp, std::numeric_limits<float>::quiet_NaN());
  safi_dsp_set_strength(dsp, std::numeric_limits<float>::quiet_NaN());
  safi_dsp_set_profile(dsp, 99);

  std::vector<float> input(4096 * 2, 0.3f);
  std::vector<float> output(4096 * 2, 0.0f);
  check(safi_dsp_process(dsp, input.data(), output.data(), 4096) == 4096,
        "non-finite setters keep processing");
  check(all_finite(output), "non-finite setters do not poison the output");
  safi_dsp_destroy(dsp);
}

void test_determinism() {
  std::mt19937 rng(777U);
  std::uniform_real_distribution<float> dist(-0.5f, 0.5f);
  std::vector<float> input(static_cast<size_t>(8192) * 2);
  for (float& value : input) {
    value = dist(rng);
  }
  const std::vector<float> first = run_engine(input, 48000, 2, 1.0f, 128);
  const std::vector<float> second = run_engine(input, 48000, 2, 1.0f, 128);
  check(std::memcmp(first.data(), second.data(),
                    first.size() * sizeof(float)) == 0,
        "QDSP is deterministic");
  check(all_finite(first), "random QDSP output is finite");
}

void test_reset_and_modes() {
  safi_dsp_t* dsp = safi_dsp_create(48000, 2);
  if (dsp == nullptr) {
    check(false, "create for reset test");
    return;
  }
  std::vector<float> input(2048 * 2, 0.1f);
  std::vector<float> output(2048 * 2, 0.0f);

  safi_dsp_set_mode(dsp, SAFI_MODE_QDSP);
  safi_dsp_set_strength(dsp, 1.0f);
  check(safi_dsp_process(dsp, input.data(), output.data(), 2048) == 2048,
        "QDSP processes a block");
  check(all_finite(output), "QDSP block is finite");

  safi_dsp_reset(dsp);
  safi_dsp_reset(nullptr);
  check(safi_dsp_process(dsp, input.data(), output.data(), 2048) == 2048,
        "QDSP processes after reset");

  safi_dsp_set_mode(dsp, 999);
  std::vector<float> passthrough(2048 * 2, 0.0f);
  check(safi_dsp_process(dsp, input.data(), passthrough.data(), 2048) == 2048,
        "unknown mode falls back to passthrough");
  check(std::memcmp(input.data(), passthrough.data(),
                    input.size() * sizeof(float)) == 0,
        "unknown mode is bit-exact passthrough");

  safi_dsp_set_strength(dsp, 5.0f);
  safi_dsp_set_strength(dsp, -1.0f);
  check(safi_dsp_process(dsp, input.data(), passthrough.data(), 2048) == 2048,
        "strength clamping keeps processing");
  safi_dsp_destroy(dsp);
}

}  // namespace

int main() {
  test_create_and_destroy();
  test_passthrough();
  test_invalid_arguments();
  test_non_finite_sanitized();
  test_kernels();
  test_music_kernels();
  test_stft_reconstruction();
  test_latency();
  test_separation();
  test_profiles_and_loudness();
  test_am_tone_loudness();
  test_stationary_music_suppressed();
  test_ducking_switch();
  test_music_preserve();
  test_sparse_side_music();
  test_band_separation();
  test_nonfinite_setters();
  test_mono_and_strength();
  test_determinism();
  test_reset_and_modes();

  std::printf("\n%d checks, %d failures\n", g_checks, g_failures);
  return g_failures == 0 ? 0 : 1;
}

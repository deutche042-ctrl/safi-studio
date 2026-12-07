#include "stft.h"

#include <cstring>
#include <new>

namespace safi {
namespace {

float* alloc_floats(int count) {
  return new (std::nothrow) float[static_cast<size_t>(count)]();
}

void free_floats(float*& pointer) {
  delete[] pointer;
  pointer = nullptr;
}

}  // namespace

Stft::~Stft() {
  free_floats(window_);
  free_floats(history_);
  free_floats(overlap_);
  free_floats(time_);
  free_floats(hop_out_);
  kiss_fftr_free(forward_);
  kiss_fftr_free(inverse_);
}

bool Stft::init(int channels) {
  if (channels != 1 && channels != 2) {
    return false;
  }
  channels_ = channels;
  window_ = alloc_floats(kFftSize);
  history_ = alloc_floats(channels * kFftSize);
  overlap_ = alloc_floats(channels * kFftSize);
  time_ = alloc_floats(kFftSize);
  hop_out_ = alloc_floats(channels * kHopSize);
  forward_ = kiss_fftr_alloc(kFftSize, 0, nullptr, nullptr);
  inverse_ = kiss_fftr_alloc(kFftSize, 1, nullptr, nullptr);
  if (window_ == nullptr || history_ == nullptr || overlap_ == nullptr ||
      time_ == nullptr || hop_out_ == nullptr || forward_ == nullptr ||
      inverse_ == nullptr) {
    return false;
  }

  for (int i = 0; i < kFftSize; ++i) {
    const float hann = 0.5f - 0.5f * std::cos(2.0f * kPi * static_cast<float>(i) /
                                              static_cast<float>(kFftSize));
    window_[i] = std::sqrt(hann > 0.0f ? hann : 0.0f);
  }
  reset();
  return true;
}

void Stft::reset() {
  const size_t count = static_cast<size_t>(channels_) * kFftSize;
  std::memset(history_, 0, count * sizeof(float));
  std::memset(overlap_, 0, count * sizeof(float));
  std::memset(hop_out_, 0, static_cast<size_t>(channels_) * kHopSize * sizeof(float));
  std::memset(time_, 0, static_cast<size_t>(kFftSize) * sizeof(float));
}

void Stft::push_hop(const float* interleaved) {
  for (int channel = 0; channel < channels_; ++channel) {
    float* history = history_ + channel * kFftSize;
    std::memmove(history, history + kHopSize,
                 static_cast<size_t>(kFftSize - kHopSize) * sizeof(float));
    float* tail = history + (kFftSize - kHopSize);
    for (int i = 0; i < kHopSize; ++i) {
      tail[i] = interleaved[i * channels_ + channel];
    }
  }
}

void Stft::analyze(int channel, kiss_fft_cpx* spectrum) {
  const float* history = history_ + channel * kFftSize;
  for (int i = 0; i < kFftSize; ++i) {
    time_[i] = history[i] * window_[i];
  }
  kiss_fftr(forward_, time_, spectrum);
}

void Stft::synthesize(int channel, const kiss_fft_cpx* spectrum) {
  kiss_fftri(inverse_, spectrum, time_);
  float* overlap = overlap_ + channel * kFftSize;
  for (int i = 0; i < kFftSize; ++i) {
    overlap[i] += time_[i] * window_[i] * kSynthesisScale;
  }
  float* hop = hop_out_ + channel * kHopSize;
  for (int i = 0; i < kHopSize; ++i) {
    hop[i] = overlap[i];
  }
  std::memmove(overlap, overlap + kHopSize,
               static_cast<size_t>(kFftSize - kHopSize) * sizeof(float));
  std::memset(overlap + (kFftSize - kHopSize), 0,
              static_cast<size_t>(kHopSize) * sizeof(float));
}

const float* Stft::dry_hop(int channel) const {
  return history_ + channel * kFftSize;
}

const float* Stft::hop_output(int channel) const {
  return hop_out_ + channel * kHopSize;
}

}  // namespace safi

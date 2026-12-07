#ifndef SAFI_STFT_H
#define SAFI_STFT_H

#include "kernels.h"
#include "kiss_fftr.h"

namespace safi {

/*
 * 75%-overlap STFT with sqrt-Hann analysis/synthesis windows.
 * All buffers are allocated in init(); analyze/synthesize never allocate.
 */
class Stft {
 public:
  Stft() = default;
  ~Stft();
  Stft(const Stft&) = delete;
  Stft& operator=(const Stft&) = delete;

  bool init(int channels);
  void reset();

  /* Appends one hop of interleaved input to the analysis history. */
  void push_hop(const float* interleaved);

  /* Fills `spectrum` (kBins) for one channel. */
  void analyze(int channel, kiss_fft_cpx* spectrum);

  /* Overlap-adds one channel and stores its output hop. */
  void synthesize(int channel, const kiss_fft_cpx* spectrum);

  /* Oldest kHopSize input frames of the current window (latency-aligned dry). */
  const float* dry_hop(int channel) const;

  /* kHopSize synthesized frames for one channel. */
  const float* hop_output(int channel) const;

 private:
  int channels_ = 0;
  float* window_ = nullptr;
  float* history_ = nullptr;
  float* overlap_ = nullptr;
  float* time_ = nullptr;
  float* hop_out_ = nullptr;
  kiss_fftr_cfg forward_ = nullptr;
  kiss_fftr_cfg inverse_ = nullptr;
};

}  // namespace safi

#endif /* SAFI_STFT_H */

#include "safi_dsp.h"

#include "kernels.h"
#include "stft.h"

#include <cmath>
#include <cstring>
#include <new>

namespace {

constexpr int32_t kMinSampleRate = 8000;
constexpr int32_t kMaxSampleRate = 192000;
constexpr int32_t kMaxBlockFrames = 65536;
constexpr int kQueueFrames = 1024;
constexpr float kInputCeiling = 8.0f;

float* alloc_floats(int count) {
  return new (std::nothrow) float[static_cast<size_t>(count)]();
}

kiss_fft_cpx* alloc_spectrum(int count) {
  return new (std::nothrow) kiss_fft_cpx[static_cast<size_t>(count)]();
}

void free_floats(float*& pointer) {
  delete[] pointer;
  pointer = nullptr;
}

void free_spectrum(kiss_fft_cpx*& pointer) {
  delete[] pointer;
  pointer = nullptr;
}

float magnitude(const kiss_fft_cpx& value) {
  return std::sqrt(value.r * value.r + value.i * value.i);
}

bool valid_format(int32_t sample_rate, int32_t channels) noexcept {
  const bool rate_ok =
      sample_rate >= kMinSampleRate && sample_rate <= kMaxSampleRate;
  return rate_ok && (channels == 1 || channels == 2);
}

}  // namespace

struct safi_dsp {
  int32_t sample_rate = 0;
  int32_t channels = 0;
  int32_t mode = SAFI_MODE_PASSTHROUGH;
  float strength = 1.0f;

  safi::Stft stft;

  float* in_hop = nullptr;
  int32_t in_fill = 0;
  float* raw_hop = nullptr;
  float* raw_hist = nullptr;
  float* out_queue = nullptr;
  int32_t out_head = 0;
  int32_t out_len = 0;

  kiss_fft_cpx* spec_l = nullptr;
  kiss_fft_cpx* spec_r = nullptr;
  kiss_fft_cpx* spec_mid = nullptr;
  kiss_fft_cpx* spec_side = nullptr;
  float* mag_l = nullptr;
  float* mag_r = nullptr;
  float* mag_mid = nullptr;
  float* frame_hist = nullptr;
  int32_t frame_pos = 0;
  int32_t frame_count = 0;
  float* mask_smooth = nullptr;
  float* noise_est = nullptr;
  float* prev_mag = nullptr;
  float* time_median = nullptr;
  float* freq_median = nullptr;
  float* band_gain = nullptr;
  float* mod_mask = nullptr;

  int32_t profile = SAFI_PROFILE_BALANCED;
  float mod_weight = 0.35f;
  float gate_floor = 0.22f;
  float side_scale = 1.0f;
  float duck_depth = 1.0f;
  float makeup = 1.0f;
  float debug_presence = 0.0f;
  float debug_mask = 0.0f;
  float debug_out_rms = 0.0f;

  float smooth_up = 0.0f;
  float smooth_down = 0.0f;
  int32_t transient_hold = 0;
  int32_t silence_hops = 0;
  float duck_gain = 1.0f;
  float dc_coeff = 0.0f;
  float dc_prev_in[2] = {0.0f, 0.0f};
  float dc_prev_out[2] = {0.0f, 0.0f};
};

namespace {

void apply_profile(safi_dsp* dsp, int32_t profile) {
  switch (profile) {
    case SAFI_PROFILE_STRONG_MUSIC:
      dsp->mod_weight = 0.15f;
      dsp->gate_floor = 0.15f;
      dsp->side_scale = 0.70f;
      break;
    case SAFI_PROFILE_NATURAL:
      dsp->mod_weight = 0.75f;
      dsp->gate_floor = 0.30f;
      dsp->side_scale = 1.50f;
      break;
    case SAFI_PROFILE_BALANCED:
    default:
      profile = SAFI_PROFILE_BALANCED;
      dsp->mod_weight = 0.35f;
      dsp->gate_floor = 0.22f;
      dsp->side_scale = 1.0f;
      break;
  }
  dsp->profile = profile;
}

void release(safi_dsp* dsp) {
  if (dsp == nullptr) {
    return;
  }
  free_floats(dsp->in_hop);
  free_floats(dsp->raw_hop);
  free_floats(dsp->raw_hist);
  free_floats(dsp->out_queue);
  free_spectrum(dsp->spec_l);
  free_spectrum(dsp->spec_r);
  free_spectrum(dsp->spec_mid);
  free_spectrum(dsp->spec_side);
  free_floats(dsp->mag_l);
  free_floats(dsp->mag_r);
  free_floats(dsp->mag_mid);
  free_floats(dsp->frame_hist);
  free_floats(dsp->mask_smooth);
  free_floats(dsp->noise_est);
  free_floats(dsp->prev_mag);
  free_floats(dsp->time_median);
  free_floats(dsp->freq_median);
  free_floats(dsp->band_gain);
  free_floats(dsp->mod_mask);
  delete dsp;
}

void reset_state(safi_dsp* dsp) {
  dsp->stft.reset();
  std::memset(dsp->in_hop, 0,
              static_cast<size_t>(safi::kHopSize) * dsp->channels * sizeof(float));
  std::memset(dsp->raw_hop, 0,
              static_cast<size_t>(safi::kHopSize) * dsp->channels * sizeof(float));
  std::memset(dsp->raw_hist, 0,
              static_cast<size_t>(safi::kFftSize) * dsp->channels * sizeof(float));
  std::memset(dsp->out_queue, 0,
              static_cast<size_t>(kQueueFrames) * dsp->channels * sizeof(float));
  std::memset(dsp->frame_hist, 0,
              static_cast<size_t>(safi::kFrameHistory) * safi::kBins * sizeof(float));
  std::memset(dsp->mask_smooth, 0, static_cast<size_t>(safi::kBins) * sizeof(float));
  std::memset(dsp->noise_est, 0, static_cast<size_t>(safi::kBins) * sizeof(float));
  std::memset(dsp->prev_mag, 0, static_cast<size_t>(safi::kBins) * sizeof(float));
  std::memset(dsp->mod_mask, 0, static_cast<size_t>(safi::kBins) * sizeof(float));
  dsp->makeup = 1.0f;
  dsp->in_fill = 0;
  dsp->out_head = 0;
  dsp->out_len = 0;
  dsp->frame_pos = safi::kFrameHistory - 1;
  dsp->frame_count = 0;
  dsp->transient_hold = 0;
  dsp->silence_hops = 0;
  dsp->duck_gain = 1.0f;
  dsp->dc_prev_in[0] = 0.0f;
  dsp->dc_prev_in[1] = 0.0f;
  dsp->dc_prev_out[0] = 0.0f;
  dsp->dc_prev_out[1] = 0.0f;
  dsp->debug_presence = 0.0f;
  dsp->debug_mask = 0.0f;
  dsp->debug_out_rms = 0.0f;
}

void process_hop(safi_dsp* dsp) {
  const int channels = dsp->channels;
  const int hops = safi::kHopSize;
  const int bins = safi::kBins;
  const float sample_rate = static_cast<float>(dsp->sample_rate);
  const float hop_seconds = static_cast<float>(hops) / sample_rate;

  /* Keep the unprocessed hop as the latency-aligned A/B reference. */
  std::memcpy(dsp->raw_hop, dsp->in_hop,
              static_cast<size_t>(hops) * channels * sizeof(float));
  for (int c = 0; c < channels; ++c) {
    float* history = dsp->raw_hist + c * safi::kFftSize;
    std::memmove(history, history + hops,
                 static_cast<size_t>(safi::kFftSize - hops) * sizeof(float));
    float* tail = history + (safi::kFftSize - hops);
    for (int i = 0; i < hops; ++i) {
      tail[i] = dsp->raw_hop[i * channels + c];
    }
  }

  for (int i = 0; i < hops; ++i) {
    for (int c = 0; c < channels; ++c) {
      const int index = i * channels + c;
      const float x = dsp->in_hop[index];
      const float y = x - dsp->dc_prev_in[c] + dsp->dc_coeff * dsp->dc_prev_out[c];
      dsp->dc_prev_in[c] = x;
      dsp->dc_prev_out[c] = y;
      dsp->in_hop[index] = y;
    }
  }

  dsp->stft.push_hop(dsp->in_hop);
  dsp->stft.analyze(0, dsp->spec_l);
  if (channels == 2) {
    dsp->stft.analyze(1, dsp->spec_r);
  } else {
    std::memcpy(dsp->spec_r, dsp->spec_l,
                sizeof(kiss_fft_cpx) * static_cast<size_t>(bins));
  }

  float mid_energy = 0.0f;
  for (int k = 0; k < bins; ++k) {
    const float lr = dsp->spec_l[k].r;
    const float li = dsp->spec_l[k].i;
    const float rr = dsp->spec_r[k].r;
    const float ri = dsp->spec_r[k].i;

    const float ml = std::sqrt(lr * lr + li * li);
    const float mr = std::sqrt(rr * rr + ri * ri);
    dsp->mag_l[k] = ml;
    dsp->mag_r[k] = mr;

    dsp->spec_mid[k].r = 0.5f * (lr + rr);
    dsp->spec_mid[k].i = 0.5f * (li + ri);
    dsp->spec_side[k].r = 0.5f * (lr - rr);
    dsp->spec_side[k].i = 0.5f * (li - ri);
    const float mm = magnitude(dsp->spec_mid[k]);
    dsp->mag_mid[k] = mm;
    mid_energy += mm * mm;
  }

  dsp->frame_pos = (dsp->frame_pos + 1) % safi::kFrameHistory;
  std::memcpy(dsp->frame_hist + dsp->frame_pos * bins, dsp->mag_mid,
              static_cast<size_t>(bins) * sizeof(float));
  if (dsp->frame_count < safi::kFrameHistory) {
    ++dsp->frame_count;
  }

  float scratch[safi::kMedianSpan];
  for (int k = 0; k < bins; ++k) {
    float sum = 0.0f;
    float sumsq = 0.0f;
    for (int f = 0; f < dsp->frame_count; ++f) {
      const float value = dsp->frame_hist[f * bins + k];
      scratch[f] = value;
      sum += value;
      sumsq += value * value;
    }
    dsp->time_median[k] = safi::median_values(scratch, dsp->frame_count);

    const float frame_scale = static_cast<float>(dsp->frame_count) + 1e-9f;
    const float mean = sum / frame_scale;
    float variance = sumsq / frame_scale - mean * mean;
    if (variance < 0.0f) {
      variance = 0.0f;
    }
    const float cv = std::sqrt(variance) / (mean + 1e-9f);
    dsp->mod_mask[k] = safi::clampf((cv - 0.05f) / 0.20f, 0.0f, 1.0f);

    int low = k - safi::kMedianSpan / 2;
    if (low < 0) {
      low = 0;
    }
    int high = k + safi::kMedianSpan / 2;
    if (high > bins - 1) {
      high = bins - 1;
    }
    const int count = high - low + 1;
    for (int i = 0; i < count; ++i) {
      scratch[i] = dsp->mag_mid[low + i];
    }
    dsp->freq_median[k] = safi::median_values(scratch, count);
  }

  const float flux =
      safi::spectral_flux(dsp->prev_mag, dsp->mag_mid, bins, mid_energy);
  if (flux > 0.35f) {
    dsp->transient_hold = static_cast<int32_t>(0.030f * sample_rate /
                                               static_cast<float>(hops)) + 1;
  }
  std::memcpy(dsp->prev_mag, dsp->mag_mid,
              static_cast<size_t>(bins) * sizeof(float));

  int transient_low = static_cast<int>(2000.0f * safi::kFftSize / sample_rate);
  int transient_high = static_cast<int>(8000.0f * safi::kFftSize / sample_rate);
  if (transient_low < 0) {
    transient_low = 0;
  }
  if (transient_high > bins - 1) {
    transient_high = bins - 1;
  }

  float voice_energy = 0.0f;
  float mask_sum = 0.0f;
  for (int k = 0; k < bins; ++k) {
    const float h = dsp->time_median[k];
    const float p = dsp->freq_median[k];
    const float harmonic_mask = safi::hpss_mask(h, p);

    const float ml = dsp->mag_l[k];
    const float mr = dsp->mag_r[k];
    const float denominator = ml * mr + 1e-9f;
    const float rho = safi::clampf(
        (dsp->spec_l[k].r * dsp->spec_r[k].r +
         dsp->spec_l[k].i * dsp->spec_r[k].i) /
            denominator,
        -1.0f, 1.0f);
    const float pan = (ml - mr) / (ml + mr + 1e-9f);
    const float coherence = 2.0f * ml * mr / (ml * ml + mr * mr + 1e-9f);
    const float center = safi::center_mask(pan, coherence, rho);

    const float mag = dsp->mag_mid[k];
    float noise = dsp->noise_est[k];
    if (noise <= 0.0f) {
      noise = mag;
    } else if (mag < noise) {
      noise = 0.85f * noise + 0.15f * mag;
    } else {
      noise = 0.999f * noise + 0.001f * mag;
    }
    dsp->noise_est[k] = noise;
    const float gate = safi::wiener_gain(mag, noise, dsp->gate_floor);
    const float speech_shape =
        dsp->mod_weight + (1.0f - dsp->mod_weight) * dsp->mod_mask[k];

    float target = center * harmonic_mask * speech_shape * gate;
    if (target < 0.03f) {
      target = 0.03f;
    }
    float smoothed = dsp->mask_smooth[k];
    if (target > smoothed) {
      smoothed = dsp->smooth_up * smoothed + (1.0f - dsp->smooth_up) * target;
    } else {
      smoothed = dsp->smooth_down * smoothed + (1.0f - dsp->smooth_down) * target;
    }
    if (dsp->transient_hold > 0 && k >= transient_low && k <= transient_high &&
        smoothed < 0.7f) {
      smoothed = 0.7f;
    }
    dsp->mask_smooth[k] = smoothed;

    const float voice = smoothed * mag;
    voice_energy += voice * voice;
    mask_sum += smoothed;
  }
  if (dsp->transient_hold > 0) {
    --dsp->transient_hold;
  }

  const float voice_ratio = voice_energy / (mid_energy + safi::kEps);
  float modulation_energy = 0.0f;
  for (int k = 0; k < bins; ++k) {
    const float mag = dsp->mag_mid[k];
    modulation_energy += dsp->mod_mask[k] * mag * mag;
  }
  const float presence = modulation_energy / (mid_energy + safi::kEps);
  dsp->debug_presence = presence;
  dsp->debug_mask = mask_sum / static_cast<float>(bins);
  const float mid_rms = std::sqrt(mid_energy / static_cast<float>(safi::kFftSize));
  const bool voice_present =
      (presence > 0.1f || voice_ratio > 0.22f) && mid_rms > 0.001f;
  if (voice_present) {
    dsp->silence_hops = 0;
  } else if (dsp->silence_hops < 1000000) {
    ++dsp->silence_hops;
  }
  const bool ducked =
      static_cast<float>(dsp->silence_hops) * hop_seconds >= 1.0f;
  const float duck_target = ducked ? dsp->duck_depth : 1.0f;
  const float tau = duck_target < dsp->duck_gain ? 0.030f : 0.150f;
  const float duck_coeff = safi::one_pole_coeff(hop_seconds, tau);
  dsp->duck_gain =
      duck_coeff * dsp->duck_gain + (1.0f - duck_coeff) * duck_target;

  /* Level matching: restore the voice to its input level instead of letting
     suppression turn into a volume drop. Applied to the mid path only so the
     side attenuation is preserved. */
  float speech_out_energy = 0.0f;
  for (int k = 0; k < bins; ++k) {
    const float voice = dsp->mask_smooth[k] * dsp->mag_mid[k];
    speech_out_energy += voice * voice;
  }
  float target_makeup = 1.0f;
  if (presence > 0.1f && speech_out_energy > 1e-9f) {
    target_makeup = safi::clampf(
        std::sqrt(mid_energy / speech_out_energy), 1.0f, 3.0f);
  }
  const float makeup_coeff = safi::one_pole_coeff(hop_seconds, 0.30f);
  dsp->makeup =
      makeup_coeff * dsp->makeup + (1.0f - makeup_coeff) * target_makeup;

  for (int k = 0; k < bins; ++k) {
    const float mid_gain = dsp->mask_smooth[k] * dsp->makeup;
    float side_gain = dsp->band_gain[k] * dsp->side_scale;
    if (side_gain > 0.95f) {
      side_gain = 0.95f;
    }
    const float mr = dsp->spec_mid[k].r;
    const float mi = dsp->spec_mid[k].i;
    const float sr = dsp->spec_side[k].r;
    const float si = dsp->spec_side[k].i;
    dsp->spec_l[k].r = mr * mid_gain + sr * side_gain;
    dsp->spec_l[k].i = mi * mid_gain + si * side_gain;
    dsp->spec_r[k].r = mr * mid_gain - sr * side_gain;
    dsp->spec_r[k].i = mi * mid_gain - si * side_gain;
  }

  dsp->stft.synthesize(0, dsp->spec_l);
  if (channels == 2) {
    dsp->stft.synthesize(1, dsp->spec_r);
  }

  {
    float out_sum = 0.0f;
    for (int i = 0; i < hops; ++i) {
      const float left = dsp->stft.hop_output(0)[i];
      const float right = channels == 2 ? dsp->stft.hop_output(1)[i] : left;
      const float mid = 0.5f * (left + right);
      out_sum += mid * mid;
    }
    dsp->debug_out_rms =
        std::sqrt(out_sum / static_cast<float>(hops));
  }

  const float wet_gain = dsp->duck_gain * 1.25f;
  for (int i = 0; i < hops; ++i) {
    const int slot = (dsp->out_head + dsp->out_len) & (kQueueFrames - 1);
    for (int c = 0; c < channels; ++c) {
      const float dry = dsp->raw_hist[c * safi::kFftSize + i];
      const float wet = dsp->stft.hop_output(c)[i] * wet_gain;
      const float mixed = dry + dsp->strength * (wet - dry);
      dsp->out_queue[slot * channels + c] = safi::soft_clip(mixed);
    }
    ++dsp->out_len;
  }
}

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

int32_t process_qdsp(safi_dsp* dsp, const float* in, float* out,
                     int32_t frames) {
  const int channels = dsp->channels;
  for (int32_t i = 0; i < frames; ++i) {
    for (int c = 0; c < channels; ++c) {
      float sample = in[i * channels + c];
      if (!std::isfinite(sample)) {
        sample = 0.0f;
      } else {
        sample = safi::clampf(sample, -kInputCeiling, kInputCeiling);
      }
      dsp->in_hop[dsp->in_fill * channels + c] = sample;
    }

    /* Emit before the block is appended so the hop lands exactly kFftSize late. */
    if (dsp->out_len > 0) {
      const int slot = dsp->out_head;
      for (int c = 0; c < channels; ++c) {
        out[i * channels + c] = dsp->out_queue[slot * channels + c];
      }
      dsp->out_head = (slot + 1) & (kQueueFrames - 1);
      --dsp->out_len;
    } else {
      for (int c = 0; c < channels; ++c) {
        out[i * channels + c] = 0.0f;
      }
    }

    ++dsp->in_fill;
    if (dsp->in_fill == safi::kHopSize) {
      process_hop(dsp);
      dsp->in_fill = 0;
    }
  }
  return frames;
}

}  // namespace

extern "C" {

safi_dsp_t* safi_dsp_create(int32_t sample_rate, int32_t channels) {
  if (!valid_format(sample_rate, channels)) {
    return nullptr;
  }
  safi_dsp* dsp = new (std::nothrow) safi_dsp();
  if (dsp == nullptr) {
    return nullptr;
  }

  dsp->sample_rate = sample_rate;
  dsp->channels = channels;
  dsp->mode = SAFI_MODE_PASSTHROUGH;
  dsp->strength = 1.0f;

  if (!dsp->stft.init(channels)) {
    release(dsp);
    return nullptr;
  }

  dsp->in_hop = alloc_floats(safi::kHopSize * channels);
  dsp->raw_hop = alloc_floats(safi::kHopSize * channels);
  dsp->raw_hist = alloc_floats(safi::kFftSize * channels);
  dsp->out_queue = alloc_floats(kQueueFrames * channels);
  dsp->spec_l = alloc_spectrum(safi::kBins);
  dsp->spec_r = alloc_spectrum(safi::kBins);
  dsp->spec_mid = alloc_spectrum(safi::kBins);
  dsp->spec_side = alloc_spectrum(safi::kBins);
  dsp->mag_l = alloc_floats(safi::kBins);
  dsp->mag_r = alloc_floats(safi::kBins);
  dsp->mag_mid = alloc_floats(safi::kBins);
  dsp->frame_hist = alloc_floats(safi::kFrameHistory * safi::kBins);
  dsp->mask_smooth = alloc_floats(safi::kBins);
  dsp->noise_est = alloc_floats(safi::kBins);
  dsp->prev_mag = alloc_floats(safi::kBins);
  dsp->time_median = alloc_floats(safi::kBins);
  dsp->freq_median = alloc_floats(safi::kBins);
  dsp->band_gain = alloc_floats(safi::kBins);
  dsp->mod_mask = alloc_floats(safi::kBins);

  if (dsp->in_hop == nullptr || dsp->raw_hop == nullptr ||
      dsp->raw_hist == nullptr || dsp->out_queue == nullptr ||
      dsp->spec_l == nullptr || dsp->spec_r == nullptr ||
      dsp->spec_mid == nullptr || dsp->spec_side == nullptr ||
      dsp->mag_l == nullptr || dsp->mag_r == nullptr ||
      dsp->mag_mid == nullptr || dsp->frame_hist == nullptr ||
      dsp->mask_smooth == nullptr || dsp->noise_est == nullptr ||
      dsp->prev_mag == nullptr || dsp->time_median == nullptr ||
      dsp->freq_median == nullptr || dsp->band_gain == nullptr ||
      dsp->mod_mask == nullptr) {
    release(dsp);
    return nullptr;
  }

  const float hop_seconds =
      static_cast<float>(safi::kHopSize) / static_cast<float>(sample_rate);
  dsp->smooth_up = safi::one_pole_coeff(hop_seconds, 0.008f);
  dsp->smooth_down = safi::one_pole_coeff(hop_seconds, 0.120f);
  dsp->dc_coeff = safi::dc_blocker_coeff(static_cast<float>(sample_rate), 90.0f);

  for (int k = 0; k < safi::kBins; ++k) {
    const float hz = static_cast<float>(k) * static_cast<float>(sample_rate) /
                     static_cast<float>(safi::kFftSize);
    dsp->band_gain[k] = safi::side_gain(hz);
  }

  reset_state(dsp);
  return dsp;
}

void safi_dsp_destroy(safi_dsp_t* dsp) { release(dsp); }

void safi_dsp_reset(safi_dsp_t* dsp) {
  if (dsp == nullptr) {
    return;
  }
  reset_state(dsp);
}

void safi_dsp_set_mode(safi_dsp_t* dsp, int32_t mode) {
  if (dsp == nullptr) {
    return;
  }
  if (mode != SAFI_MODE_PASSTHROUGH && mode != SAFI_MODE_QDSP) {
    mode = SAFI_MODE_PASSTHROUGH;
  }
  if (mode != dsp->mode) {
    reset_state(dsp);
  }
  dsp->mode = mode;
}

void safi_dsp_set_strength(safi_dsp_t* dsp, float strength) {
  if (dsp == nullptr || !std::isfinite(strength)) {
    return;
  }
  dsp->strength = safi::clampf(strength, 0.0f, 1.0f);
}

void safi_dsp_set_profile(safi_dsp_t* dsp, int32_t profile) {
  if (dsp == nullptr) {
    return;
  }
  apply_profile(dsp, profile);
}

void safi_dsp_set_ducking(safi_dsp_t* dsp, float depth) {
  if (dsp == nullptr || !std::isfinite(depth)) {
    return;
  }
  dsp->duck_depth = safi::clampf(depth, 0.1f, 1.0f);
}

int32_t safi_dsp_process(safi_dsp_t* dsp, const float* in, float* out,
                         int32_t frames) {
  if (dsp == nullptr || in == nullptr || out == nullptr || frames < 0 ||
      frames > kMaxBlockFrames) {
    return SAFI_E_INVALID;
  }
  if (dsp->mode == SAFI_MODE_QDSP) {
    return process_qdsp(dsp, in, out, frames);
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
  return safi::kLatencyFrames;
}

int32_t safi_dsp_hop_size(void) { return SAFI_HOP_SIZE; }

float safi_dsp_debug_presence(const safi_dsp_t* dsp) {
  return dsp == nullptr ? 0.0f : dsp->debug_presence;
}

float safi_dsp_debug_makeup(const safi_dsp_t* dsp) {
  return dsp == nullptr ? 1.0f : dsp->makeup;
}

float safi_dsp_debug_mask(const safi_dsp_t* dsp) {
  return dsp == nullptr ? 0.0f : dsp->debug_mask;
}

float safi_dsp_debug_duck(const safi_dsp_t* dsp) {
  return dsp == nullptr ? 1.0f : dsp->duck_gain;
}

float safi_dsp_debug_out_rms(const safi_dsp_t* dsp) {
  return dsp == nullptr ? 0.0f : dsp->debug_out_rms;
}

}  // extern "C"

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
  float* prev_mag = nullptr;
  float* time_median = nullptr;
  float* freq_median = nullptr;
  float* mod_mask = nullptr;
  float* mag_side = nullptr;
  float* bg_ring_mid = nullptr;
  float* bg_ring_side = nullptr;
  float* bg_mid = nullptr;
  float* bg_side = nullptr;
  float* scratch_bg = nullptr;
  float* mask_side = nullptr;
  float* peak_mid = nullptr;
  float* peak_side = nullptr;

  int32_t profile = SAFI_PROFILE_BALANCED;
  float mod_weight = 0.35f;
  float gate_floor = 0.22f;
  float side_scale = 1.0f;
  float duck_depth = 1.0f;
  float makeup = 1.0f;
  float debug_presence = 0.0f;
  float debug_mask = 0.0f;
  float debug_out_rms = 0.0f;

  float music_scale = 1.0f;
  /* Music-preserve path (opt-in; 0 keeps the legacy behavior). */
  float music_preserve = 0.0f;
  float music_prob = 0.0f;
  float speech_gate = 0.0f;
  int32_t gate_hold = 0;
  int32_t bg_pos = 0;
  int32_t bg_count = 0;
  uint32_t bg_hop = 0;
  float smooth_up = 0.0f;
  float smooth_down = 0.0f;
  float music_coeff = 0.0f;
  float peak_decay = 0.0f;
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
      dsp->mod_weight = 0.18f;   /* speech guard floor */
      dsp->gate_floor = 0.03f;
      dsp->side_scale = 0.90f;
      dsp->music_scale = 1.05f;  /* gamma scale */
      break;
    case SAFI_PROFILE_NATURAL:
      dsp->mod_weight = 0.42f;
      dsp->gate_floor = 0.08f;
      dsp->side_scale = 1.10f;
      dsp->music_scale = 0.70f;
      break;
    case SAFI_PROFILE_BALANCED:
    default:
      profile = SAFI_PROFILE_BALANCED;
      dsp->mod_weight = 0.28f;
      dsp->gate_floor = 0.05f;
      dsp->side_scale = 1.0f;
      dsp->music_scale = 0.90f;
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
  free_floats(dsp->prev_mag);
  free_floats(dsp->time_median);
  free_floats(dsp->freq_median);
  free_floats(dsp->mod_mask);
  free_floats(dsp->mag_side);
  free_floats(dsp->bg_ring_mid);
  free_floats(dsp->bg_ring_side);
  free_floats(dsp->bg_mid);
  free_floats(dsp->bg_side);
  free_floats(dsp->scratch_bg);
  free_floats(dsp->mask_side);
  free_floats(dsp->peak_mid);
  free_floats(dsp->peak_side);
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
  std::memset(dsp->prev_mag, 0, static_cast<size_t>(safi::kBins) * sizeof(float));
  std::memset(dsp->mod_mask, 0, static_cast<size_t>(safi::kBins) * sizeof(float));
  std::memset(dsp->bg_ring_mid, 0,
              static_cast<size_t>(safi::kBgLen) * safi::kBins * sizeof(float));
  std::memset(dsp->bg_ring_side, 0,
              static_cast<size_t>(safi::kBgLen) * safi::kBins * sizeof(float));
  std::memset(dsp->bg_mid, 0, static_cast<size_t>(safi::kBins) * sizeof(float));
  std::memset(dsp->bg_side, 0, static_cast<size_t>(safi::kBins) * sizeof(float));
  std::memset(dsp->mask_side, 0, static_cast<size_t>(safi::kBins) * sizeof(float));
  std::memset(dsp->peak_mid, 0, static_cast<size_t>(safi::kBins) * sizeof(float));
  std::memset(dsp->peak_side, 0, static_cast<size_t>(safi::kBins) * sizeof(float));
  dsp->bg_pos = safi::kBgLen - 1;
  dsp->bg_count = 0;
  dsp->bg_hop = 0;
  dsp->makeup = 1.0f;
  dsp->in_fill = 0;
  dsp->out_head = 0;
  dsp->out_len = 0;
  dsp->frame_pos = safi::kFrameHistory - 1;
  dsp->frame_count = 0;
  dsp->transient_hold = 0;
  dsp->silence_hops = 0;
  dsp->duck_gain = 1.0f;
  dsp->music_prob = 0.0f;
  dsp->speech_gate = 0.0f;
  dsp->gate_hold = 0;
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
    dsp->mag_side[k] = magnitude(dsp->spec_side[k]);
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

  /* Frame-level music/speech evidence from features already computed this
     hop. Music is stationary and harmonically dense; speech is modulated and
     concentrated in the consonant band. */
  float modulation_energy = 0.0f;
  float low_energy = 0.0f;
  float side_energy = 0.0f;
  float harmonic_energy = 0.0f;
  float bed_energy = 0.0f;
  for (int k = 0; k < bins; ++k) {
    const float hz =
        static_cast<float>(k) * sample_rate / static_cast<float>(safi::kFftSize);
    const float mag2 = dsp->mag_mid[k] * dsp->mag_mid[k];
    modulation_energy += dsp->mod_mask[k] * mag2;
    if (hz < 300.0f) {
      low_energy += mag2;
    }
    side_energy += dsp->mag_side[k] * dsp->mag_side[k];
    harmonic_energy +=
        safi::hpss_mask(dsp->time_median[k], dsp->freq_median[k]) * mag2;
    const float bed = dsp->bg_mid[k] < dsp->mag_mid[k] ? dsp->bg_mid[k]
                                                       : dsp->mag_mid[k];
    bed_energy += bed * bed;
  }
  const float frame_energy = mid_energy + safi::kEps;
  const float presence = modulation_energy / frame_energy;
  const float mid_rms =
      std::sqrt(mid_energy / static_cast<float>(safi::kFftSize));
  const float harmonic_ratio = harmonic_energy / frame_energy;
  const float music_target = safi::music_probability(
      presence, bed_energy / frame_energy, low_energy / frame_energy,
      side_energy / (mid_energy + side_energy + safi::kEps), harmonic_ratio);
  dsp->music_prob = dsp->music_coeff * dsp->music_prob +
                    (1.0f - dsp->music_coeff) * music_target;
  dsp->debug_presence = presence;

  /* Speech gate with hangover: suppression may only act while speech is
     actually present. Strong modulation always counts; weak evidence needs
     the music detector not to be confident. */
  const bool strong_speech =
      presence > 0.25f && harmonic_ratio > 0.30f && dsp->music_prob < 0.92f;
  const bool weak_speech =
      presence > 0.12f && harmonic_ratio > 0.20f && dsp->music_prob < 0.70f;
  const bool speech_now =
      mid_rms > 0.001f &&
      (strong_speech || (weak_speech && dsp->music_prob < 0.70f));
  const int32_t hangover_hops =
      static_cast<int32_t>(0.300f * sample_rate / static_cast<float>(hops)) + 1;
  if (speech_now) {
    dsp->gate_hold = hangover_hops;
  }
  const float gate_target = dsp->gate_hold > 0 ? 1.0f : 0.0f;
  if (dsp->gate_hold > 0) {
    --dsp->gate_hold;
  }
  const float gate_tau = gate_target > dsp->speech_gate ? 0.008f : 0.160f;
  const float gate_coeff = safi::one_pole_coeff(hop_seconds, gate_tau);
  dsp->speech_gate =
      gate_coeff * dsp->speech_gate + (1.0f - gate_coeff) * gate_target;

  /* Long-window magnitude medians estimate the repeating/sustained music bed.
     Speech is intermittent per bin, so its long median sits well below the
     running level; sustained music sits at the running level. While speech is
     present the bed is frozen so the voice cannot inflate it. */
  const bool speech_hold = dsp->speech_gate > 0.5f;
  /* Only the preserve path may freeze the bed: a false-positive gate in
     removal mode would otherwise stop the bed from ever filling. */
  const bool freeze_bed = dsp->music_preserve > 0.0f && speech_hold;
  if (!freeze_bed && (dsp->bg_hop % safi::kBgDecim) == 0) {
    dsp->bg_pos = (dsp->bg_pos + 1) % safi::kBgLen;
    std::memcpy(dsp->bg_ring_mid + dsp->bg_pos * bins, dsp->mag_mid,
                static_cast<size_t>(bins) * sizeof(float));
    std::memcpy(dsp->bg_ring_side + dsp->bg_pos * bins, dsp->mag_side,
                static_cast<size_t>(bins) * sizeof(float));
    if (dsp->bg_count < safi::kBgLen) {
      ++dsp->bg_count;
    }
    for (int k = 0; k < bins; ++k) {
      for (int f = 0; f < dsp->bg_count; ++f) {
        dsp->scratch_bg[f] = dsp->bg_ring_mid[f * bins + k];
      }
      const float bed_percentile = dsp->music_preserve > 0.0f ? 0.20f : 0.75f;
      dsp->bg_mid[k] =
          safi::percentile_n(dsp->scratch_bg, dsp->bg_count, bed_percentile);
      for (int f = 0; f < dsp->bg_count; ++f) {
        dsp->scratch_bg[f] = dsp->bg_ring_side[f * bins + k];
      }
      dsp->bg_side[k] =
          safi::percentile_n(dsp->scratch_bg, dsp->bg_count, bed_percentile);
    }
  }
  ++dsp->bg_hop;

  /* Peak-hold catches sparse/transient music (leads, hats, stabs) that a
     median misses entirely. Frozen while speech is present. */
  if (!speech_hold) {
    for (int k = 0; k < bins; ++k) {
      dsp->peak_mid[k] =
          std::fmax(dsp->mag_mid[k], dsp->peak_decay * dsp->peak_mid[k]);
      dsp->peak_side[k] =
          std::fmax(dsp->mag_side[k], dsp->peak_decay * dsp->peak_side[k]);
    }
  }

  int transient_low = static_cast<int>(2000.0f * safi::kFftSize / sample_rate);
  int transient_high = static_cast<int>(8000.0f * safi::kFftSize / sample_rate);
  if (transient_low < 0) {
    transient_low = 0;
  }
  if (transient_high > bins - 1) {
    transient_high = bins - 1;
  }

  /* Music-preserve decision for this hop. The lift fades to 30% while the
     speech gate is open so music is bounded, not removed, during speech. */
  const float preserve = dsp->music_preserve;
  const float gate = dsp->speech_gate;
  const float music = dsp->music_prob;
  const float preserve_lift = preserve * music * (1.0f - 0.70f * gate);
  const float music_floor =
      preserve * safi::clampf((music - 0.30f) / 0.70f, 0.0f, 1.0f) * 0.5f;

  float voice_energy = 0.0f;
  float speech_in_energy = 0.0f;
  float speech_out_energy = 0.0f;
  float mask_sum = 0.0f;
  for (int k = 0; k < bins; ++k) {
    const float hz =
        static_cast<float>(k) * sample_rate / static_cast<float>(safi::kFftSize);
    const float harm = safi::hpss_mask(dsp->time_median[k], dsp->freq_median[k]);
    const float percussion = (1.0f - harm) * safi::percussive_weight(hz);
    const float gamma = safi::music_gamma(hz, dsp->music_scale);
    const float gamma_side = safi::music_gamma(hz, dsp->music_scale * 1.30f);
    const float guard = dsp->mod_weight * dsp->mod_mask[k];

    /* Mid: Wiener suppression against the long-window music bed. Strong peaks
       (speech attacks) survive; anything close to the bed (music) is removed. */
    const float mag = dsp->mag_mid[k];
    float b = dsp->bg_mid[k];
    if (preserve <= 0.0f && gate < 0.5f) {
      b = std::fmax(b, dsp->time_median[k]);
      b = std::fmax(b, 0.6f * dsp->peak_mid[k]);
    }
    float target = 1.0f;
    if (b > safi::kEps) {
      const float gb = gamma * b;
      target = (mag * mag) / (mag * mag + gb * gb + safi::kEps);
    }
    if (preserve <= 0.0f || gate > 0.5f) {
      target *= (1.0f - 0.45f * percussion);
    }
    if (gate > 0.5f && target < guard) {
      target = guard;
    }
    if ((preserve <= 0.0f || gate > 0.5f) && dsp->transient_hold > 0 &&
        hz < 500.0f) {
      /* Kick/bass attacks are low, tonal and transient: neither the long
         median nor HPSS percussion catches them. Speech has almost no
         sub-500 Hz attack energy, so suppressing it here is safe. */
      target *= 0.4f;
    }
    if (target < dsp->gate_floor) {
      target = dsp->gate_floor;
    }
    target += preserve_lift * (1.0f - target);
    if (target < music_floor) {
      target = music_floor;
    }
    if (gate > 0.5f) {
      const float speech_conf = gate * (1.0f - music) * dsp->mod_mask[k];
      const float protect =
          0.55f * speech_conf * safi::speech_protect_weight(hz);
      target += (1.0f - target) * protect;
    }
    float smoothed = dsp->mask_smooth[k];
    if (target > smoothed) {
      smoothed = dsp->smooth_up * smoothed + (1.0f - dsp->smooth_up) * target;
    } else {
      smoothed = dsp->smooth_down * smoothed + (1.0f - dsp->smooth_down) * target;
    }
    if (gate > 0.5f && music < 0.70f && dsp->transient_hold > 0 &&
        k >= transient_low && k <= transient_high && harm > 0.4f &&
        smoothed < 0.7f) {
      smoothed = 0.7f;
    }
    dsp->mask_smooth[k] = smoothed;

    /* Track clearly-kept (speech) energy and its output level for a makeup that
       only ever boosts speech-like bins, never music bins. */
    if ((preserve <= 0.0f || (gate > 0.5f && music < 0.5f)) &&
        smoothed > 0.5f) {
      speech_in_energy += mag * mag;
      speech_out_energy += (smoothed * mag) * (smoothed * mag);
    }

    /* Side: same Wiener suppression against the side band's own music bed. */
    const float side_mag = dsp->mag_side[k];
    float bs = dsp->bg_side[k];
    if (preserve <= 0.0f && gate < 0.5f) {
      bs = std::fmax(bs, 0.6f * dsp->peak_side[k]);
    }
    float side_target = 1.0f;
    if (bs > safi::kEps) {
      const float gbs = gamma_side * bs;
      side_target =
          (side_mag * side_mag) / (side_mag * side_mag + gbs * gbs + safi::kEps);
    }
    if (preserve <= 0.0f || gate > 0.5f) {
      side_target *= (1.0f - 0.45f * percussion);
    }
    if (gate > 0.5f && side_target < 0.3f * guard) {
      side_target = 0.3f * guard;
    }
    if ((preserve <= 0.0f || gate > 0.5f) && dsp->transient_hold > 0 &&
        hz < 500.0f) {
      side_target *= 0.4f;
    }
    if (side_target < dsp->gate_floor) {
      side_target = dsp->gate_floor;
    }
    side_target += preserve_lift * (1.0f - side_target);
    if (side_target < music_floor) {
      side_target = music_floor;
    }
    if (gate > 0.5f) {
      const float speech_conf = gate * (1.0f - music) * dsp->mod_mask[k];
      const float protect =
          0.55f * speech_conf * safi::speech_protect_weight(hz);
      side_target += (1.0f - side_target) * protect;
    }
    float side_smoothed = dsp->mask_side[k];
    if (side_target > side_smoothed) {
      side_smoothed =
          dsp->smooth_up * side_smoothed + (1.0f - dsp->smooth_up) * side_target;
    } else {
      side_smoothed =
          dsp->smooth_down * side_smoothed + (1.0f - dsp->smooth_down) * side_target;
    }
    if (gate > 0.5f && music < 0.70f && dsp->transient_hold > 0 &&
        k >= transient_low && k <= transient_high && harm > 0.4f &&
        side_smoothed < 0.7f) {
      side_smoothed = 0.7f;
    }
    dsp->mask_side[k] = side_smoothed;

    const float voice = smoothed * mag;
    voice_energy += voice * voice;
    mask_sum += smoothed;
  }
  if (dsp->transient_hold > 0) {
    --dsp->transient_hold;
  }

  const float voice_ratio = voice_energy / (mid_energy + safi::kEps);
  dsp->debug_mask = mask_sum / static_cast<float>(bins);
  /* Never duck detected music: ducking is for residual noise between speech
     bursts, and the user asked for the music bed to stay. */
  const bool music_hold = dsp->music_preserve > 0.0f && dsp->music_prob > 0.55f;
  const bool voice_present =
      !music_hold && (presence > 0.1f || voice_ratio > 0.22f) && mid_rms > 0.001f;
  if (music_hold || voice_present) {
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

  /* Speech-selective makeup: restore the level of bins the mask clearly kept
     (speech), without touching the suppressed music bins. */
  float target_makeup = 1.0f;
  if (dsp->music_preserve > 0.0f && gate < 0.5f) {
    target_makeup = 1.0f;
  } else if (speech_out_energy > 1e-9f) {
    const float makeup_cap = dsp->music_preserve > 0.0f ? 1.4f : 1.25f;
    target_makeup = safi::clampf(
        std::sqrt(speech_in_energy / speech_out_energy), 1.0f, makeup_cap);
  }
  const float makeup_coeff = safi::one_pole_coeff(hop_seconds, 0.30f);
  dsp->makeup =
      makeup_coeff * dsp->makeup + (1.0f - makeup_coeff) * target_makeup;

  for (int k = 0; k < bins; ++k) {
    float mid_gain = dsp->mask_smooth[k];
    /* Apply the speech makeup smoothly so the keep=0.5 edge cannot click, and
       so music bins (low keep) never receive it. */
    const float makeup_weight =
        safi::clampf((mid_gain - 0.3f) / 0.4f, 0.0f, 1.0f);
    mid_gain *= 1.0f + (dsp->makeup - 1.0f) * makeup_weight;
    float side_gain = dsp->mask_side[k] * dsp->side_scale;
    if (side_gain > 0.98f) {
      side_gain = 0.98f;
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

  const float wet_gain = dsp->duck_gain;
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
  dsp->prev_mag = alloc_floats(safi::kBins);
  dsp->time_median = alloc_floats(safi::kBins);
  dsp->freq_median = alloc_floats(safi::kBins);
  dsp->mod_mask = alloc_floats(safi::kBins);
  dsp->mag_side = alloc_floats(safi::kBins);
  dsp->bg_ring_mid = alloc_floats(safi::kBgLen * safi::kBins);
  dsp->bg_ring_side = alloc_floats(safi::kBgLen * safi::kBins);
  dsp->bg_mid = alloc_floats(safi::kBins);
  dsp->bg_side = alloc_floats(safi::kBins);
  dsp->scratch_bg = alloc_floats(safi::kBgLen);
  dsp->mask_side = alloc_floats(safi::kBins);
  dsp->peak_mid = alloc_floats(safi::kBins);
  dsp->peak_side = alloc_floats(safi::kBins);

  if (dsp->in_hop == nullptr || dsp->raw_hop == nullptr ||
      dsp->raw_hist == nullptr || dsp->out_queue == nullptr ||
      dsp->spec_l == nullptr || dsp->spec_r == nullptr ||
      dsp->spec_mid == nullptr || dsp->spec_side == nullptr ||
      dsp->mag_l == nullptr || dsp->mag_r == nullptr ||
      dsp->mag_mid == nullptr || dsp->frame_hist == nullptr ||
      dsp->mask_smooth == nullptr || dsp->prev_mag == nullptr ||
      dsp->time_median == nullptr ||
      dsp->freq_median == nullptr || dsp->mod_mask == nullptr ||
      dsp->mag_side == nullptr ||
      dsp->bg_ring_mid == nullptr || dsp->bg_ring_side == nullptr ||
      dsp->bg_mid == nullptr || dsp->bg_side == nullptr ||
      dsp->scratch_bg == nullptr || dsp->mask_side == nullptr ||
      dsp->peak_mid == nullptr || dsp->peak_side == nullptr) {
    release(dsp);
    return nullptr;
  }

  const float hop_seconds =
      static_cast<float>(safi::kHopSize) / static_cast<float>(sample_rate);
  dsp->smooth_up = safi::one_pole_coeff(hop_seconds, 0.012f);
  dsp->smooth_down = safi::one_pole_coeff(hop_seconds, 0.180f);
  dsp->music_coeff = safi::one_pole_coeff(hop_seconds, 0.080f);
  dsp->peak_decay = safi::one_pole_coeff(hop_seconds, 0.600f);
  dsp->dc_coeff = safi::dc_blocker_coeff(static_cast<float>(sample_rate), 90.0f);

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

void safi_dsp_set_music_preserve(safi_dsp_t* dsp, float amount) {
  if (dsp == nullptr || !std::isfinite(amount)) {
    return;
  }
  dsp->music_preserve = safi::clampf(amount, 0.0f, 1.0f);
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

float safi_dsp_debug_music(const safi_dsp_t* dsp) {
  return dsp == nullptr ? 0.0f : dsp->music_prob;
}

float safi_dsp_debug_out_rms(const safi_dsp_t* dsp) {
  return dsp == nullptr ? 0.0f : dsp->debug_out_rms;
}

}  // extern "C"

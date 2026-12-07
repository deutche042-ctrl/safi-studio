/*
 * Safi-Studio Q-DSP engine — public C ABI.
 *
 * Contract:
 *  - Interleaved float32 samples. Mono (1) or stereo (2) only.
 *  - No allocation, no locks and no I/O inside safi_dsp_process().
 *  - Any failure must degrade to passthrough (fail-open), never silence.
 *  - Builds are C++20 for native tests and Emscripten/WASM SIMD for the extension.
 */
#ifndef SAFI_DSP_H
#define SAFI_DSP_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define SAFI_DSP_ABI_VERSION 1

/* STFT geometry fixed by docs/06-dsp-chain.md (N_FFT 1024, 75% overlap). */
#define SAFI_FFT_SIZE 1024
#define SAFI_HOP_SIZE 256

typedef struct safi_dsp safi_dsp_t;

typedef enum safi_status {
  SAFI_OK = 0,
  SAFI_E_INVALID = -1,
  SAFI_E_STATE = -2
} safi_status;

typedef enum safi_mode {
  SAFI_MODE_PASSTHROUGH = 0,
  SAFI_MODE_QDSP = 1
} safi_mode;

typedef enum safi_profile {
  SAFI_PROFILE_BALANCED = 0,
  SAFI_PROFILE_STRONG_MUSIC = 1,
  SAFI_PROFILE_NATURAL = 2
} safi_profile;

/* Returns NULL on invalid format or allocation failure. */
safi_dsp_t* safi_dsp_create(int32_t sample_rate, int32_t channels);

/* NULL-safe. */
void safi_dsp_destroy(safi_dsp_t* dsp);

/* Clears internal state; configuration and mode are preserved. NULL-safe. */
void safi_dsp_reset(safi_dsp_t* dsp);

/* Unknown modes fall back to passthrough. NULL-safe. */
void safi_dsp_set_mode(safi_dsp_t* dsp, int32_t mode);

/* Strength is clamped to [0, 1]. NULL-safe. */
void safi_dsp_set_strength(safi_dsp_t* dsp, float strength);

/* Separation profile; unknown values fall back to balanced. NULL-safe. */
void safi_dsp_set_profile(safi_dsp_t* dsp, int32_t profile);

/* Gain applied while no voice is present, clamped to [0.1, 1]. 1 = off. */
void safi_dsp_set_ducking(safi_dsp_t* dsp, float depth);

/*
 * Music-preservation amount, clamped to [0, 1]. 0 keeps the legacy
 * suppress-everything behavior; 1 keeps detected music near full level
 * (bounded to about -6 dB while speech is present). NULL-safe.
 */
void safi_dsp_set_music_preserve(safi_dsp_t* dsp, float amount);

/*
 * Processes `frames` interleaved frames in place or out of place.
 * Returns the number of frames processed, or a negative safi_status.
 * Non-finite input samples are replaced with 0 (a NaN/Inf must never reach
 * the destination node).
 */
int32_t safi_dsp_process(safi_dsp_t* dsp, const float* in, float* out,
                         int32_t frames);

/*
 * Engine algorithmic latency in frames: SAFI_FFT_SIZE (1024) for the QDSP
 * path. Passthrough is immediate, but hosts should treat 1024 as the engine
 * latency so mode changes do not shift the timeline.
 */
int32_t safi_dsp_latency_frames(const safi_dsp_t* dsp);

int32_t safi_dsp_hop_size(void);

/* Diagnostics: 0 when the pinned KISS FFT round-trip passes. */
int32_t safi_dsp_fft_selftest(void);

/* Last-hop internals for CI diagnostics. */
float safi_dsp_debug_presence(const safi_dsp_t* dsp);
float safi_dsp_debug_makeup(const safi_dsp_t* dsp);
float safi_dsp_debug_mask(const safi_dsp_t* dsp);
float safi_dsp_debug_duck(const safi_dsp_t* dsp);
/* Smoothed music likelihood from the last hop (0..1). */
float safi_dsp_debug_music(const safi_dsp_t* dsp);
/* Pre-mix synthesis RMS (before ducking, wet gain, strength and limiter). */
float safi_dsp_debug_out_rms(const safi_dsp_t* dsp);

#ifdef __cplusplus
}
#endif

#endif /* SAFI_DSP_H */

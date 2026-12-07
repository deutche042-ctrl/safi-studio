#!/usr/bin/env python3
"""Objective quality metrics for the Safi Q-DSP evaluation corpus.

Runs on GitHub Actions only. Reads the corpus (dry + ground-truth stems) and the
engine output (wet), computes band-energy, level, artifact and BSS-Eval-lite
metrics, writes metrics.json + per-case spectrograms, and enforces the
no-regression gate against ci/eval/baseline.json.

Usage: python ci/eval/metrics.py <corpusDir> [baselinePath]
"""
from __future__ import annotations

import json
import math
import sys
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
TARGETS = ROOT / "targets.json"
LATENCY = 1024
WARMUP_S = 0.6
EPS = 1e-12

N_FFT = 2048
HOP = 512


def read_wav(path: Path):
    with wave.open(str(path), "rb") as handle:
        channels = handle.getnchannels()
        sample_rate = handle.getframerate()
        frames = handle.getnframes()
        raw = handle.readframes(frames)
    data = np.frombuffer(raw, dtype="<i2").astype(np.float64) / 32768.0
    return data.reshape(-1, channels), sample_rate


def stft_power(x: np.ndarray) -> np.ndarray:
    """Power spectrogram of a 1-D signal (frames x bins)."""
    if len(x) < N_FFT:
        return np.zeros((1, N_FFT // 2 + 1))
    frames = 1 + (len(x) - N_FFT) // HOP
    idx = np.arange(N_FFT)[None, :] + HOP * np.arange(frames)[:, None]
    window = np.hanning(N_FFT)
    spec = np.fft.rfft(x[idx] * window, axis=1)
    return (np.abs(spec) ** 2).astype(np.float64)


def band_energy(x2d: np.ndarray, sample_rate: int, lo: float, hi: float) -> float:
    total = 0.0
    freqs = np.fft.rfftfreq(N_FFT, 1.0 / sample_rate)
    mask = (freqs >= lo) & (freqs <= hi)
    for channel in range(x2d.shape[1]):
        power = stft_power(x2d[:, channel])
        total += float(power[:, mask].sum())
    return total / x2d.shape[1]


def db_ratio(high: float, low: float) -> float:
    return 10.0 * math.log10((high + EPS) / (low + EPS))


def bss_eval_lite(y: np.ndarray, target: np.ndarray, interference: np.ndarray):
    """BSS-Eval with the identity distortion filter (BSS-Eval v3 style)."""
    es = float(target @ target)
    en = float(interference @ interference)
    if es < 1e-9:
        return None
    proj_target = (float(y @ target) / es) * target
    proj_interf = ((float(y @ interference) / en) * interference) if en > 1e-9 else np.zeros_like(y)
    artifact = y - proj_target - proj_interf
    e_t = float(proj_target @ proj_target)
    e_i = float(proj_interf @ proj_interf)
    e_a = float(artifact @ artifact)
    sdr = db_ratio(e_t, e_i + e_a)
    sir = db_ratio(e_t, e_i) if e_i > 1e-9 else 60.0
    sar = db_ratio(e_t + e_i, e_a)
    return sdr, sir, sar


def band_filter(x: np.ndarray, sample_rate: int, lo: float, hi: float) -> np.ndarray:
    spectrum = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(len(x), 1.0 / sample_rate)
    spectrum[(freqs < lo) | (freqs > hi)] = 0.0
    return np.fft.irfft(spectrum, n=len(x))


def projection_gain_db(wet2d: np.ndarray, ref2d: np.ndarray, sample_rate: int,
                       lo: float, hi: float):
    """Least-squares gain of the reference component inside wet, band-limited.

    Robust to leakage from the other source (music) because the projection is
    taken only against the reference (speech) stem in the requested band.
    """
    num = 0.0
    den = 0.0
    for channel in range(wet2d.shape[1]):
        y = band_filter(wet2d[:, channel], sample_rate, lo, hi)
        r = band_filter(ref2d[:, channel], sample_rate, lo, hi)
        num += float(y @ r)
        den += float(r @ r)
    if den < 1e-9:
        return None
    gain = num / den
    return 20.0 * math.log10(max(gain, 1e-6))


def holes_fraction(dry2d: np.ndarray, wet2d: np.ndarray, speech2d: np.ndarray,
                   music2d: np.ndarray, sample_rate: int) -> float:
    """Over-suppression of speech-dominant time-frequency bins.

    Counts bins where speech clearly dominates the music, yet the engine removed
    most of the energy that was present in the input. A perfect passthrough and
    a clean music removal both score ~0; damaging speech scores high.
    """
    freqs = np.fft.rfftfreq(N_FFT, 1.0 / sample_rate)
    band = (freqs >= 300.0) & (freqs <= 8000.0)
    holes = 0.0
    active = 0.0
    for channel in range(speech2d.shape[1]):
        ps = stft_power(speech2d[:, channel])
        pm = stft_power(music2d[:, channel])
        pd = stft_power(dry2d[:, channel])
        pw = stft_power(wet2d[:, channel])
        frames = min(ps.shape[0], pm.shape[0], pd.shape[0], pw.shape[0])
        ps, pm, pd, pw = ps[:frames], pm[:frames], pd[:frames], pw[:frames]
        frame_energy = ps.sum(axis=1)
        if frame_energy.max() <= 0:
            continue
        threshold = 0.2 * np.percentile(frame_energy, 90)
        active_frames = frame_energy > threshold
        if not active_frames.any():
            continue
        speech_dominant = (ps > 2.0 * pm) & band[None, :]
        hole = pw < 0.25 * pd
        holes += float(np.sum(speech_dominant[active_frames] & hole[active_frames]))
        active += float(np.sum(speech_dominant[active_frames]))
    return holes / active if active > 0 else 0.0


def clicks_per_second(wet2d: np.ndarray, sample_rate: int, seconds: float) -> float:
    mono = wet2d.mean(axis=1)
    if len(mono) < 3:
        return 0.0
    second = np.diff(np.diff(mono))
    level = math.sqrt(float(np.mean(mono * mono)) + EPS)
    threshold = 8.0 * level
    count = int(np.sum(np.abs(second) > threshold))
    return count / max(seconds, EPS)


def analyse(case_dir: Path):
    meta = json.loads((case_dir / "meta.json").read_text(encoding="utf-8"))
    mix, sr = read_wav(case_dir / "mix.wav")
    wet, _ = read_wav(case_dir / "wet.wav")
    speech, _ = read_wav(case_dir / "speech.wav")
    music, _ = read_wav(case_dir / "music.wav")

    start = int(WARMUP_S * sr)
    end = min(len(mix), len(wet)) - LATENCY
    if end - start < N_FFT * 2:
        start = 0
        end = min(len(mix), len(wet)) - LATENCY
    wet_a = wet[LATENCY + start : LATENCY + end]
    dry_a = mix[start:end]
    sp_a = speech[start:end]
    mu_a = music[start:end]
    seconds = (end - start) / sr

    result = {
        "id": meta["id"],
        "category": meta["category"],
        "sampleRate": sr,
        "channels": meta["channels"],
        "seconds": round(seconds, 3),
    }

    if meta["hasMusic"]:
        dry_band = band_energy(dry_a, sr, 100.0, 6000.0)
        wet_band = band_energy(wet_a, sr, 100.0, 6000.0)
        result["music_suppression_db"] = round(db_ratio(dry_band, wet_band), 3)

    if meta["hasSpeech"]:
        speech_gain = projection_gain_db(wet_a, sp_a, sr, 300.0, 3400.0)
        if speech_gain is not None:
            result["speech_delta_db"] = round(speech_gain, 3)
        hf_gain = projection_gain_db(wet_a, sp_a, sr, 4000.0, 8000.0)
        if hf_gain is not None:
            result["hf_delta_db"] = round(hf_gain, 3)
        result["holes"] = round(holes_fraction(dry_a, wet_a, sp_a, mu_a, sr), 4)
        result["clicks_per_s"] = round(clicks_per_second(wet_a, sr, seconds), 4)

    if meta["hasSpeech"] and meta["hasMusic"]:
        y = wet_a.reshape(-1)
        s = sp_a.reshape(-1)
        n = mu_a.reshape(-1)
        bss = bss_eval_lite(y, s, n)
        if bss is not None:
            result["sdr_lite_db"] = round(bss[0], 3)
            result["sir_lite_db"] = round(bss[1], 3)
            result["sar_lite_db"] = round(bss[2], 3)

    return result


def mean(values):
    values = [v for v in values if v is not None]
    return sum(values) / len(values) if values else None


def aggregate(cases):
    music = [c for c in cases if c["category"] == "music-only"]
    speech = [c for c in cases if c.get("has_speech", True) and "speech_delta_db" in c]
    mixed = [c for c in cases if "sdr_lite_db" in c]

    agg = {}
    agg["music_suppression_db"] = round(mean([c["music_suppression_db"] for c in music]), 3) if music else None
    deltas = [c["speech_delta_db"] for c in cases if "speech_delta_db" in c]
    agg["speech_delta_db"] = round(mean(deltas), 3) if deltas else None
    agg["speech_abs_delta_db"] = round(mean([abs(d) for d in deltas]), 3) if deltas else None
    agg["speech_delta_spread"] = round(max((abs(d) for d in deltas), default=0.0), 3)
    agg["hf_delta_db"] = round(mean([c["hf_delta_db"] for c in cases if "hf_delta_db" in c]), 3)
    agg["holes"] = round(mean([c["holes"] for c in cases if "holes" in c]), 4)
    agg["clicks_per_s"] = round(mean([c["clicks_per_s"] for c in cases if "clicks_per_s" in c]), 4)
    agg["sdr_lite_db"] = round(mean([c["sdr_lite_db"] for c in mixed]), 3) if mixed else None
    agg["sir_lite_db"] = round(mean([c["sir_lite_db"] for c in mixed]), 3) if mixed else None
    agg["sar_lite_db"] = round(mean([c["sar_lite_db"] for c in mixed]), 3) if mixed else None
    return agg


def render_spectrograms(cases, corpus_dir: Path):
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except Exception as error:  # pragma: no cover - CI always installs matplotlib
        print(f"spectrograms: skipped ({error})")
        return
    written = 0
    for case in cases:
        try:
            directory = corpus_dir / case["id"]
            mix, _ = read_wav(directory / "mix.wav")
            wet, _ = read_wav(directory / "wet.wav")
            speech, _ = read_wav(directory / "speech.wav")
            panels = [("dry (input)", mix), ("wet (engine)", wet), ("speech ref", speech)]
            fig, axes = plt.subplots(len(panels), 1, figsize=(9, 6), sharex=True)
            for axis, (title, data) in zip(axes, panels):
                mono = data.mean(axis=1)
                power = stft_power(mono)
                image = 10.0 * np.log10(power.T + EPS)
                axis.imshow(image, origin="lower", aspect="auto", cmap="magma",
                            vmin=-120, vmax=-30)
                axis.set_ylabel(title, fontsize=8)
                axis.set_yticks([])
            axes[-1].set_xlabel("frame")
            fig.suptitle(case["id"] + " (" + case["category"] + ")", fontsize=9)
            fig.tight_layout()
            fig.savefig(directory / "spectrogram.png", dpi=90)
            plt.close(fig)
            written += 1
        except Exception as error:  # never fail the gate over a plot
            print(f"spectrograms: {case.get('id')} failed ({error})")
    print("spectrograms: " + str(written) + " written")


def gate(agg, baseline, targets):
    """Hard limits (must pass) plus aspirational goals (reported only).

    The earlier gate only checked "no regression vs baseline"; a near-passthrough
    engine that removed ~2 dB passed CI while missing the 12 dB goal by ~10 dB.
    The hard limits below now fail the job when music removal is too weak or
    speech is damaged beyond +/-3 dB.
    """
    goals = targets["goals"]
    hard = targets.get("hard", {})
    report = {"goals": {}, "hard": {}, "regressions": [], "passed": True}

    def emit(name, value, limit, mode):
        if value is None:
            report["goals"][name] = "n/a"
            return
        ok = value >= limit if mode == "min" else value <= limit
        report["goals"][name] = ("met" if ok else "not-met") + f" ({value} vs {limit})"

    emit("music_suppression_db", agg.get("music_suppression_db"), goals["music_suppression_db"], "min")
    emit("speech_abs_delta_db", agg.get("speech_abs_delta_db"), goals["speech_delta_db_abs_max"], "max")
    emit("holes", agg.get("holes"), goals["holes_max"], "max")
    emit("clicks_per_s", agg.get("clicks_per_s"), goals["clicks_per_s_max"], "max")

    def enforce(name, value, limit, mode):
        report["hard"][name] = "n/a"
        if value is None:
            return
        ok = value >= limit if mode == "min" else value <= limit
        report["hard"][name] = ("ok" if ok else "FAIL") + f" ({value} vs {limit})"
        if not ok:
            report["regressions"].append(f"{name}: {value} fails hard limit {limit}")

    enforce("music_suppression_db", agg.get("music_suppression_db"),
            hard.get("music_suppression_db_min", 9.0), "min")
    enforce("speech_abs_delta_db", agg.get("speech_abs_delta_db"),
            hard.get("speech_abs_delta_db_max", 3.0), "max")
    enforce("holes", agg.get("holes"), hard.get("holes_max", 0.15), "max")
    enforce("clicks_per_s", agg.get("clicks_per_s"), hard.get("clicks_per_s_max", 2.0), "max")

    if baseline and baseline.get("aggregate"):
        base = baseline["aggregate"]
        for key in ("sir_lite_db", "sdr_lite_db"):
            current = agg.get(key)
            previous = base.get(key)
            if current is not None and previous is not None and current < previous - 2.0:
                report["regressions"].append(f"{key}: {current} < baseline {previous} - 2.0")

    report["passed"] = len(report["regressions"]) == 0
    return report


def main() -> int:
    corpus_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "out"
    baseline_path = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / "baseline.json"
    targets = json.loads(TARGETS.read_text(encoding="utf-8"))

    case_dirs = sorted(p for p in corpus_dir.iterdir() if (p / "meta.json").is_file())
    cases = [analyse(case_dir) for case_dir in case_dirs]
    for case in cases:
        meta = json.loads((corpus_dir / case["id"] / "meta.json").read_text(encoding="utf-8"))
        case["has_speech"] = meta["hasSpeech"]
        case["has_music"] = meta["hasMusic"]

    agg = aggregate(cases)
    baseline = None
    if baseline_path.is_file():
        baseline = json.loads(baseline_path.read_text(encoding="utf-8"))
    report = gate(agg, baseline, targets)

    payload = {
        "schema": 1,
        "corpus": str(corpus_dir),
        "aggregate": agg,
        "gate": report,
        "cases": cases,
    }
    (corpus_dir / "metrics.json").write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")

    print("== quality metrics ==")
    print(f"{'case':34} {'sup_dB':>8} {'dl_dB':>8} {'hf_dB':>8} {'holes':>7} {'click/s':>8} {'sir':>7}")
    for case in cases:
        print(
            f"{case['id']:34} "
            f"{case.get('music_suppression_db', float('nan')):8.2f} "
            f"{case.get('speech_delta_db', float('nan')):8.2f} "
            f"{case.get('hf_delta_db', float('nan')):8.2f} "
            f"{case.get('holes', float('nan')):7.3f} "
            f"{case.get('clicks_per_s', float('nan')):8.3f} "
            f"{case.get('sir_lite_db', float('nan')):7.2f}"
        )
    print("-- aggregate --")
    for key, value in agg.items():
        print(f"  {key:24} {value}")
    print("-- goals (aspirational) --")
    for key, value in report["goals"].items():
        print(f"  {key:22} {value}")
    print("-- hard gate --")
    for key, value in report.get("hard", {}).items():
        print(f"  {key:22} {value}")

    render_spectrograms(cases, corpus_dir)

    if not report["passed"]:
        print("gate: FAILED", file=sys.stderr)
        for regression in report["regressions"]:
            print(f"  - {regression}", file=sys.stderr)
        return 1
    print("gate: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

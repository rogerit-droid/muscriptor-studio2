"""Digital Signal Processing (DSP) engine with NumPy + optional SciPy/SoundFile/FFmpeg for local & Vercel."""

from __future__ import annotations

import io
import math
import os
import shutil
import subprocess
import tempfile
import wave
from typing import Any, Iterator

import numpy as np

try:
    import soundfile as sf  # type: ignore
except Exception:  # pragma: no cover - slim serverless fallback
    sf = None  # type: ignore

try:
    from scipy import ndimage, signal  # type: ignore
except Exception:  # pragma: no cover - slim serverless fallback
    ndimage = None  # type: ignore
    signal = None  # type: ignore

from backend.music_engine.mt3_vocab import INSTRUMENT_FAMILY

SAMPLE_RATE = 44100


def _find_ffmpeg() -> str | None:
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def encode_wav_bytes(samples: np.ndarray, sr: int = SAMPLE_RATE) -> bytes:
    """Write float32 [-1, 1] mono or stereo PCM array into 16-bit WAV bytes without requiring soundfile."""
    arr = np.asarray(samples, dtype=np.float32)
    if arr.ndim == 1:
        arr = arr[:, None]
    buf = io.BytesIO()
    if sf is not None:
        sf.write(buf, arr, sr, format="WAV", subtype="PCM_16")
        return buf.getvalue()
    pcm16 = np.clip(arr * 32767.0, -32768, 32767).astype("<i2")
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(arr.shape[1])
        wf.setsampwidth(2)
        wf.setframerate(int(sr))
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


def _read_wav_stdlib(data: bytes) -> tuple[np.ndarray, int]:
    with wave.open(io.BytesIO(data), "rb") as wf:
        n_ch = wf.getnchannels()
        sr = wf.getframerate()
        sw = wf.getsampwidth()
        raw = wf.readframes(wf.getnframes())
    if sw == 1:
        arr = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif sw == 2:
        arr = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    elif sw == 4:
        arr = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / float(1 << 31)
    else:
        raise ValueError(f"Unsupported WAV width: {sw}")
    return arr.reshape(-1, n_ch), sr


def _resample_linear_or_poly(x: np.ndarray, orig_sr: int, target_sr: int) -> np.ndarray:
    if orig_sr == target_sr or len(x) == 0:
        return x
    if signal is not None:
        g = math.gcd(int(orig_sr), int(target_sr))
        up = target_sr // g
        down = orig_sr // g
        if x.ndim == 1:
            return signal.resample_poly(x, up, down).astype(np.float32)
        return np.stack(
            [signal.resample_poly(x[:, c], up, down) for c in range(x.shape[1])], axis=1
        ).astype(np.float32)
    new_len = max(1, int(round(len(x) * target_sr / orig_sr)))
    old_idx = np.linspace(0.0, len(x) - 1, new_len)
    xp = np.arange(len(x), dtype=np.float32)
    if x.ndim == 1:
        return np.interp(old_idx, xp, x).astype(np.float32)
    return np.stack([np.interp(old_idx, xp, x[:, c]) for c in range(x.shape[1])], axis=1).astype(np.float32)


def _stft_numpy(mono: np.ndarray, sr: int, n_fft: int, hop: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    if signal is not None:
        return signal.stft(mono, fs=sr, nperseg=n_fft, noverlap=n_fft - hop)
    win = np.hanning(n_fft).astype(np.float32)
    pad = n_fft // 2
    padded = np.pad(mono, (pad, pad))
    n_frames = max(1, 1 + (len(padded) - n_fft) // hop)
    frames = np.lib.stride_tricks.sliding_window_view(padded, n_fft)[::hop][:n_frames]
    Z = np.fft.rfft(frames * win[None, :], axis=1).T
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr)
    times = np.arange(Z.shape[1], dtype=np.float32) * (hop / sr)
    return freqs, times, Z


def _istft_numpy(Z: np.ndarray, sr: int, n_fft: int, hop: int, length: int) -> np.ndarray:
    if signal is not None:
        _, x = signal.istft(Z, fs=sr, nperseg=n_fft, noverlap=n_fft - hop)
        return x[:length].astype(np.float32)
    win = np.hanning(n_fft).astype(np.float32)
    n_frames = Z.shape[1]
    out_len = n_frames * hop + n_fft
    y = np.zeros(out_len, dtype=np.float32)
    w_sum = np.zeros(out_len, dtype=np.float32)
    frames = np.fft.irfft(Z.T, n=n_fft, axis=1).real
    for i in range(n_frames):
        pos = i * hop
        y[pos : pos + n_fft] += frames[i] * win
        w_sum[pos : pos + n_fft] += win**2
    nz = w_sum > 1e-6
    y[nz] /= w_sum[nz]
    pad = n_fft // 2
    return y[pad : pad + length].astype(np.float32)


def _median_filter_2d(arr: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    if ndimage is not None:
        return ndimage.median_filter(arr, size=size)
    kh, kw = size
    ph, pw = kh // 2, kw // 2
    padded = np.pad(arr, ((ph, ph), (pw, pw)), mode="edge")
    if kh > 1 and kw == 1:
        win = np.lib.stride_tricks.sliding_window_view(padded, kh, axis=0)
        return np.median(win, axis=-1)
    if kw > 1 and kh == 1:
        win = np.lib.stride_tricks.sliding_window_view(padded, kw, axis=1)
        return np.median(win, axis=-1)
    return arr


def _find_peaks_1d(x: np.ndarray, height: float, distance: int) -> np.ndarray:
    if signal is not None:
        peaks, _ = signal.find_peaks(x, height=height, distance=max(1, distance))
        return peaks
    cand = np.where((x[1:-1] > x[:-2]) & (x[1:-1] >= x[2:]) & (x[1:-1] >= height))[0] + 1
    chosen: list[int] = []
    for idx in cand:
        if not chosen or (idx - chosen[-1]) >= distance:
            chosen.append(int(idx))
    return np.asarray(chosen, dtype=int)


def decode_audio_bytes(data: bytes, target_sr: int = 22050, mono: bool = True) -> tuple[np.ndarray, int]:
    """Decode WAV/FLAC/OGG/MP3/M4A/WEBM bytes into float32 array in [-1, 1]."""
    audio: np.ndarray | None = None
    sr = target_sr
    if sf is not None:
        try:
            audio, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
        except Exception:
            audio = None
    if audio is None:
        try:
            audio, sr = _read_wav_stdlib(data)
        except Exception:
            ffmpeg = _find_ffmpeg()
            if not ffmpeg:
                raise RuntimeError("Không thể giải mã định dạng audio này (thiếu FFmpeg).")
            with tempfile.NamedTemporaryFile(suffix=".input", delete=False) as f_in:
                f_in.write(data)
                in_path = f_in.name
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f_out:
                out_path = f_out.name
            try:
                proc = subprocess.run(
                    [ffmpeg, "-y", "-i", in_path, "-f", "wav", "-acodec", "pcm_s16le", out_path],
                    capture_output=True,
                    timeout=60,
                )
                if proc.returncode != 0:
                    raise RuntimeError(f"FFmpeg decode error: {proc.stderr.decode(errors='replace')[:300]}")
                with open(out_path, "rb") as fh:
                    audio, sr = _read_wav_stdlib(fh.read())
            finally:
                for p in (in_path, out_path):
                    if os.path.exists(p):
                        os.unlink(p)

    if mono:
        audio = audio.mean(axis=1)
    else:
        if audio.shape[1] == 1:
            audio = np.repeat(audio, 2, axis=1)
        elif audio.shape[1] > 2:
            audio = audio[:, :2]

    audio = _resample_linear_or_poly(audio, sr, target_sr)
    return np.ascontiguousarray(audio, dtype=np.float32), int(target_sr)


def analyze_audio_metrics(samples: np.ndarray, sr: int) -> dict[str, Any]:
    """Extract duration, peak, RMS, estimated LUFS, spectrum, and waveform peaks."""
    mono = samples.mean(axis=1) if samples.ndim == 2 else samples
    duration_s = len(mono) / max(1, sr)
    peak = float(np.max(np.abs(mono))) if len(mono) else 0.0
    rms = float(np.sqrt(np.mean(mono**2))) if len(mono) else 0.0
    lufs = float(20.0 * math.log10(max(rms, 1e-7)) - 0.691)

    bins = 120
    if len(mono) >= bins:
        chunk = len(mono) // bins
        trimmed = mono[: chunk * bins].reshape(bins, chunk)
        waveform = [round(float(v), 4) for v in np.max(np.abs(trimmed), axis=1)]
    else:
        waveform = [round(float(abs(v)), 4) for v in mono]

    if len(mono) >= 1024:
        win = np.hanning(min(len(mono), 4096))
        seg = mono[: len(win)] * win
        mag = np.abs(np.fft.rfft(seg))
        band_edges = np.linspace(1, len(mag) - 1, 17, dtype=int)
        bands = [
            round(float(np.mean(mag[band_edges[i] : max(band_edges[i] + 1, band_edges[i + 1])])), 4)
            for i in range(16)
        ]
    else:
        bands = [0.0] * 16

    return {
        "duration_s": round(duration_s, 3),
        "sample_rate": sr,
        "peak_db": round(20.0 * math.log10(max(peak, 1e-7)), 2),
        "rms_db": round(20.0 * math.log10(max(rms, 1e-7)), 2),
        "lufs_est": round(lufs, 2),
        "waveform": waveform,
        "spectrum": bands,
    }


def detect_beat_grid(mono: np.ndarray, sr: int = 22050) -> dict[str, Any]:
    """Detect BPM, beat positions, and first downbeat via spectral flux autocorrelation."""
    duration_s = len(mono) / max(1, sr)
    if duration_s < 1.5 or np.max(np.abs(mono)) < 1e-5:
        return {
            "bpm": 120.0,
            "beats_per_bar": 4,
            "first_downbeat": 0.0,
            "onset_delay": 0.0,
            "beat_subdivision": 4,
            "steady": True,
            "beats": [round(i * 0.5, 3) for i in range(max(2, int(duration_s / 0.5)))],
        }

    hop = 512
    n_fft = 2048
    _, _, Zxx = _stft_numpy(mono, sr, n_fft, hop)
    mag = np.abs(Zxx)
    log_mag = np.log1p(10.0 * mag)
    flux = np.maximum(0.0, np.diff(log_mag, axis=1, prepend=log_mag[:, :1])).sum(axis=0)
    if np.max(flux) > 0:
        flux = flux / np.max(flux)

    fps = sr / hop
    ac = np.correlate(flux - np.mean(flux), flux - np.mean(flux), mode="full")
    ac = ac[len(ac) // 2 :]
    min_lag = max(1, int(round(fps * 60.0 / 190.0)))
    max_lag = min(len(ac) - 1, int(round(fps * 60.0 / 60.0)))
    if max_lag <= min_lag:
        bpm = 120.0
    else:
        window_ac = ac[min_lag : max_lag + 1]
        best_lag = min_lag + int(np.argmax(window_ac))
        bpm = 60.0 * fps / max(1, best_lag)
        while bpm < 70:
            bpm *= 2
        while bpm > 175:
            bpm /= 2

    bpm = round(float(bpm), 1)
    period = 60.0 / bpm
    search_frames = min(len(flux), int(round(period * fps * 2)))
    best_frame = int(np.argmax(flux[: max(1, search_frames)]))
    first_downbeat = round((best_frame / fps) % period, 3)

    beats: list[float] = []
    t = first_downbeat
    while t < duration_s:
        beats.append(round(t, 3))
        t += period

    return {
        "bpm": bpm,
        "beats_per_bar": 4,
        "first_downbeat": first_downbeat,
        "onset_delay": 0.0,
        "beat_subdivision": 4,
        "steady": True,
        "beats": beats,
    }


def transcribe_audio_stream(
    mono: np.ndarray,
    sr: int = 22050,
    instruments: list[str] | None = None,
    model_size: str = "medium",
) -> Iterator[dict[str, Any]]:
    """Polyphonic spectral & transient transcription streaming MuScriptor-compatible SSE events."""
    duration_s = len(mono) / max(1, sr)
    hop = 512
    n_fft = 2048 if model_size == "small" else 4096
    freqs, times, Zxx = _stft_numpy(mono, sr, n_fft, hop)
    mag = np.abs(Zxx)

    allowed = set(instruments) if instruments else None
    include_drums = allowed is None or "drums" in allowed
    melodic_pool = [
        i
        for i in (instruments or ["acoustic_piano", "electric_bass", "clean_electric_guitar", "synth_lead"])
        if i != "drums"
    ]
    if not melodic_pool:
        melodic_pool = ["acoustic_piano"]

    bass_inst = next((i for i in melodic_pool if "bass" in i or i == "contrabass"), melodic_pool[0])
    lead_inst = next((i for i in melodic_pool if i != bass_inst), melodic_pool[0])
    chord_inst = next((i for i in melodic_pool if i not in (bass_inst, lead_inst)), lead_inst)

    n_frames = len(times)
    total_chunks = max(1, math.ceil(duration_s / 5.0))
    yield {"type": "progress", "completed": 0, "total": total_chunks}

    note_index = 0
    drum_events: list[dict[str, Any]] = []
    if include_drums and n_frames > 4:
        low_mask = (freqs >= 40) & (freqs <= 130)
        mid_mask = (freqs >= 180) & (freqs <= 800)
        high_mask = (freqs >= 4500) & (freqs <= 10500)

        for band_mask, drum_pitch, min_gap in (
            (low_mask, 36, 0.16),
            (mid_mask, 38, 0.18),
            (high_mask, 42, 0.11),
        ):
            env = mag[band_mask, :].mean(axis=0) if np.any(band_mask) else np.zeros(n_frames)
            flux = np.maximum(0.0, np.diff(env, prepend=env[0]))
            if np.max(flux) > 1e-6:
                thresh = float(np.mean(flux) + 1.45 * np.std(flux))
                peaks = _find_peaks_1d(
                    flux,
                    height=max(thresh, float(np.max(flux)) * 0.22),
                    distance=max(1, int(min_gap * sr / hop)),
                )
                for pk in peaks:
                    t0 = float(times[pk])
                    drum_events.append(
                        {
                            "pitch": drum_pitch,
                            "start": t0,
                            "end": min(duration_s, t0 + 0.12),
                            "instrument": "drums",
                            "velocity": int(min(122, 70 + 50 * (flux[pk] / np.max(flux)))),
                        }
                    )

    poly_events: list[dict[str, Any]] = []
    max_poly = 2 if model_size == "small" else (3 if model_size == "medium" else 4)
    active: dict[tuple[str, int], tuple[float, int]] = {}

    frame_step = 2 if model_size == "small" else 1
    global_max = float(np.max(mag)) + 1e-8
    frame_threshold = global_max * 0.065

    midi_bins: list[tuple[int, np.ndarray]] = []
    df = freqs[1] - freqs[0] if len(freqs) > 1 else 1.0
    for m in range(28, 97):
        f0 = 440.0 * (2.0 ** ((m - 69) / 12.0))
        mask = np.abs(freqs - f0) <= max(f0 * 0.03, df)
        if np.any(mask):
            midi_bins.append((m, np.where(mask)[0]))

    last_chunk_reported = 0
    for fi in range(0, n_frames, frame_step):
        t = float(times[fi])
        chunk_now = min(total_chunks, int(t // 5.0))
        if chunk_now > last_chunk_reported:
            last_chunk_reported = chunk_now
            yield {"type": "progress", "completed": chunk_now, "total": total_chunks}

        spec = mag[:, fi]
        if np.max(spec) < frame_threshold:
            detected_keys: set[tuple[str, int]] = set()
        else:
            scores: list[tuple[float, int]] = []
            for m, idxs in midi_bins:
                e1 = float(np.max(spec[idxs]))
                f2 = 2.0 * 440.0 * (2.0 ** ((m - 69) / 12.0))
                h2_idx = int(round(f2 / df)) if df > 0 else 0
                e2 = float(spec[h2_idx]) if 0 < h2_idx < len(spec) else 0.0
                score = e1 + 0.35 * e2
                if score > frame_threshold * 1.4:
                    scores.append((score, m))

            scores.sort(reverse=True)
            chosen: list[tuple[float, int]] = []
            for sc, m in scores:
                if any(abs(m - cm) <= 1 or abs(m - cm) == 12 for _, cm in chosen):
                    continue
                chosen.append((sc, m))
                if len(chosen) >= max_poly:
                    break

            detected_keys = set()
            for sc, m in chosen:
                if m < 50:
                    inst = bass_inst
                elif len(chosen) >= 2 and m < 64:
                    inst = chord_inst
                else:
                    inst = lead_inst
                detected_keys.add((inst, m))
                if (inst, m) not in active:
                    vel = int(min(120, max(58, 55 + 65 * (sc / global_max))))
                    active[(inst, m)] = (t, vel)

        for key in list(active.keys()):
            if key not in detected_keys:
                start_t, vel = active.pop(key)
                if t - start_t >= 0.07:
                    poly_events.append(
                        {
                            "pitch": key[1],
                            "start": round(start_t, 4),
                            "end": round(t, 4),
                            "instrument": key[0],
                            "velocity": vel,
                        }
                    )

    for key, (start_t, vel) in active.items():
        if duration_s - start_t >= 0.07:
            poly_events.append(
                {
                    "pitch": key[1],
                    "start": round(start_t, 4),
                    "end": round(duration_s, 4),
                    "instrument": key[0],
                    "velocity": vel,
                }
            )

    all_events = sorted(poly_events + drum_events, key=lambda n: (n["start"], n["pitch"]))
    for ev in all_events:
        idx = note_index
        note_index += 1
        yield {
            "type": "start",
            "index": idx,
            "pitch": int(ev["pitch"]),
            "start_time": float(ev["start"]),
            "instrument": ev["instrument"],
            "velocity": int(ev.get("velocity", 92)),
        }
        yield {
            "type": "end",
            "start_event_index": idx,
            "end_time": float(ev["end"]),
        }

    yield {"type": "progress", "completed": total_chunks, "total": total_chunks}


def separate_stems(audio: np.ndarray, sr: int = 22050) -> dict[str, np.ndarray]:
    """Separate audio into 4 stems (`vocals`, `drums`, `bass`, `other`) via STFT HPSS + Mid/Side masking."""
    if audio.ndim == 1:
        stereo = np.stack([audio, audio], axis=1)
    else:
        stereo = audio[:, :2]

    mid = 0.5 * (stereo[:, 0] + stereo[:, 1])
    side = 0.5 * (stereo[:, 0] - stereo[:, 1])

    n_fft = 2048
    hop = 512
    freqs, _, Z_mid = _stft_numpy(mid, sr, n_fft, hop)
    _, _, Z_side = _stft_numpy(side, sr, n_fft, hop)

    mag_mid = np.abs(Z_mid)
    harm = _median_filter_2d(mag_mid, size=(1, 17))
    perc = _median_filter_2d(mag_mid, size=(17, 1))
    eps = 1e-8
    h_mask = (harm**2) / (harm**2 + perc**2 + eps)
    p_mask = 1.0 - h_mask

    f_col = freqs[:, None]
    bass_band = np.clip(1.0 - (f_col - 140.0) / 140.0, 0.0, 1.0)
    vocal_band = np.exp(-0.5 * ((np.log2(np.maximum(f_col, 20.0) / 900.0)) / 1.35) ** 2)
    center_focus = np.clip(np.abs(Z_mid) / (np.abs(Z_mid) + np.abs(Z_side) + eps), 0.25, 1.0)

    Z_drums = Z_mid * p_mask * (1.0 - 0.5 * bass_band)
    Z_bass = Z_mid * bass_band * (0.75 * h_mask + 0.25)
    Z_vocals = Z_mid * h_mask * vocal_band * center_focus * (1.0 - bass_band)
    Z_other_mid = np.maximum(0.0, Z_mid - (Z_drums + Z_bass + Z_vocals))
    Z_other_l = Z_other_mid + Z_side * (1.0 - bass_band)
    Z_other_r = Z_other_mid - Z_side * (1.0 - bass_band)

    vocals = _istft_numpy(Z_vocals, sr, n_fft, hop, len(mid))
    drums = _istft_numpy(Z_drums, sr, n_fft, hop, len(mid))
    bass = _istft_numpy(Z_bass, sr, n_fft, hop, len(mid))
    other_l = _istft_numpy(Z_other_l, sr, n_fft, hop, len(mid))
    other_r = _istft_numpy(Z_other_r, sr, n_fft, hop, len(mid))

    return {
        "vocals": np.stack([vocals, vocals], axis=1),
        "drums": np.stack([drums, drums], axis=1),
        "bass": np.stack([bass, bass], axis=1),
        "other": np.stack([other_l, other_r], axis=1),
    }


def _synth_drum_hit(pitch: int, dur_s: float, sr: int) -> np.ndarray:
    n = max(1, int(min(dur_s, 0.5) * sr))
    t = np.arange(n, dtype=np.float32) / sr
    rng = np.random.default_rng(pitch)

    if pitch in (35, 36):
        freq = 52.0 + 95.0 * np.exp(-t * 36.0)
        phase = 2.0 * np.pi * np.cumsum(freq) / sr
        return (np.sin(phase) * np.exp(-t * 11.0) * 0.95).astype(np.float32)
    if pitch in (38, 40):
        tone = np.sin(2.0 * np.pi * 190.0 * t) * np.exp(-t * 22.0)
        noise = rng.standard_normal(n) * np.exp(-t * 18.0)
        return (0.45 * tone + 0.65 * noise).astype(np.float32)
    if pitch in (42, 44, 46):
        decay = 28.0 if pitch != 46 else 7.5
        noise = rng.standard_normal(n)
        hp = np.diff(noise, prepend=0.0)
        return (hp * np.exp(-t * decay) * 0.48).astype(np.float32)
    if pitch in (49, 51, 57):
        noise = rng.standard_normal(n)
        ring = np.sin(2.0 * np.pi * 520.0 * t) * 0.2
        return ((np.diff(noise, prepend=0.0) * 0.5 + ring) * np.exp(-t * 4.5)).astype(np.float32)
    freq = 110.0 + 60.0 * np.exp(-t * 16.0)
    phase = 2.0 * np.pi * np.cumsum(freq) / sr
    return (np.sin(phase) * np.exp(-t * 10.0) * 0.7).astype(np.float32)


def _synth_melodic_note(pitch: int, dur_s: float, family: str, sr: int) -> np.ndarray:
    tail = 0.22 if family in ("keys", "ep", "pluck", "bell") else 0.14
    total_dur = max(0.06, dur_s + tail)
    n = int(total_dur * sr)
    t = np.arange(n, dtype=np.float32) / sr
    f0 = 440.0 * (2.0 ** ((pitch - 69) / 12.0))

    attack_s = 0.08 if family in ("strings", "pad", "voice") else (0.025 if family in ("brass", "flute", "reed") else 0.008)
    attack_n = max(1, int(attack_s * sr))
    rel_n = max(1, int(tail * sr))
    env = np.ones(n, dtype=np.float32)
    env[: min(attack_n, n)] = np.linspace(0.0, 1.0, min(attack_n, n), dtype=np.float32)
    if family in ("keys", "ep", "pluck", "bell"):
        env *= np.exp(-t * (2.4 if family == "pluck" else 1.5))
    if rel_n < n:
        env[-rel_n:] *= np.linspace(1.0, 0.0, rel_n, dtype=np.float32)

    w = 2.0 * np.pi * f0 * t
    if family == "bass":
        wave = 0.75 * np.sin(w) + 0.35 * np.sin(2 * w) + 0.15 * np.sin(3 * w) * np.exp(-t * 6.0)
    elif family == "ep":
        mod = 2.2 * np.sin(14.0 * w) * np.exp(-t * 8.0)
        wave = 0.75 * np.sin(w + mod) + 0.25 * np.sin(2 * w)
    elif family in ("strings", "pad", "voice"):
        vib = 0.004 * np.sin(2.0 * np.pi * 5.2 * t)
        w1 = 2.0 * np.pi * f0 * (1.0 + vib) * t
        w2 = 2.0 * np.pi * (f0 * 1.003) * t
        wave = 0.45 * np.sin(w1) + 0.3 * np.sin(2 * w1) * 0.5 + 0.35 * np.sin(w2)
    elif family == "brass":
        wave = 0.5 * np.sin(w) + 0.35 * np.sin(2 * w) + 0.22 * np.sin(3 * w) + 0.12 * np.sin(4 * w)
    elif family == "dist_guitar":
        raw = 0.6 * np.sin(w) + 0.4 * np.sin(2 * w) + 0.25 * np.sin(3 * w)
        wave = np.tanh(3.2 * raw)
    elif family in ("lead", "organ"):
        wave = 0.55 * np.sin(w) + 0.35 * np.sign(np.sin(w)) * 0.35 + 0.25 * np.sin(2 * w)
    else:
        wave = 0.68 * np.sin(w) + 0.26 * np.sin(2 * w) * np.exp(-t * 2.0) + 0.12 * np.sin(3 * w) * np.exp(-t * 3.5)

    return (wave * env * 0.28).astype(np.float32)


def synthesize_notes_to_stereo(
    notes: list[dict[str, Any]],
    sr: int = SAMPLE_RATE,
    track_settings: dict[str, dict[str, Any]] | None = None,
) -> np.ndarray:
    """Render multi-track note list into stereo float32 PCM audio."""
    if not notes:
        return np.zeros((sr, 2), dtype=np.float32)

    max_end = max(float(n["end"]) for n in notes) + 0.8
    total_samples = int(max_end * sr)
    mix = np.zeros((total_samples, 2), dtype=np.float32)

    t_cfg = track_settings or {}
    any_solo = any(cfg.get("solo") for cfg in t_cfg.values())

    for n in notes:
        inst = n.get("instrument", "acoustic_piano")
        cfg = t_cfg.get(inst, {})
        if cfg.get("muted"):
            continue
        if any_solo and not cfg.get("solo"):
            continue

        gain = float(cfg.get("volume", 1.0)) * (float(n.get("velocity", 95)) / 100.0)
        pan = max(-1.0, min(1.0, float(cfg.get("pan", 0.0))))
        left_g = gain * math.cos((pan + 1.0) * math.pi / 4.0)
        right_g = gain * math.sin((pan + 1.0) * math.pi / 4.0)

        pitch = max(0, min(127, int(n["pitch"])))
        start_s = max(0.0, float(n["start"]))
        dur_s = max(0.04, float(n["end"]) - start_s)

        family = INSTRUMENT_FAMILY.get(inst, "keys")
        if family == "drums":
            sig = _synth_drum_hit(pitch, dur_s, sr)
        else:
            sig = _synth_melodic_note(pitch, dur_s, family, sr)

        s_idx = int(start_s * sr)
        e_idx = min(total_samples, s_idx + len(sig))
        seg_len = e_idx - s_idx
        if seg_len > 0:
            mix[s_idx:e_idx, 0] += sig[:seg_len] * left_g
            mix[s_idx:e_idx, 1] += sig[:seg_len] * right_g

    peak = float(np.max(np.abs(mix)))
    if peak > 0.92:
        mix = np.tanh(mix / max(0.92, peak * 0.85)) * 0.92
    return mix.astype(np.float32)


def _fft_shelf_filter(x: np.ndarray, sr: int, cutoff_hz: float, gain_db: float, low: bool) -> np.ndarray:
    """Zero-dependency frequency-domain EQ shelf filter."""
    if signal is not None:
        b, a = signal.butter(2, min(0.95, cutoff_hz / (0.5 * sr)), btype="low" if low else "high")
        band = signal.lfilter(b, a, x, axis=0)
        return x + band * ((10 ** (gain_db / 20.0)) - 1.0)
    freqs = np.fft.rfftfreq(len(x), d=1.0 / sr)
    spec = np.fft.rfft(x, axis=0)
    mult = (10 ** (gain_db / 20.0))
    mask = (1.0 / (1.0 + (freqs / cutoff_hz) ** 4)) if low else (1.0 / (1.0 + (cutoff_hz / np.maximum(freqs, 1.0)) ** 4))
    curve = 1.0 + (mult - 1.0) * mask[:, None]
    return np.fft.irfft(spec * curve, n=len(x), axis=0).astype(np.float32)


def apply_mastering_chain(
    audio: np.ndarray,
    sr: int = SAMPLE_RATE,
    effects: dict[str, Any] | None = None,
) -> np.ndarray:
    """Apply EQ, Reverb, Delay, Compression, Stereo Width, Fade, and Normalization."""
    if len(audio) == 0:
        return audio
    eff = effects or {}
    x = audio.copy() if audio.ndim == 2 else np.stack([audio, audio], axis=1)

    eq_low_db = float(eff.get("eq_low_db", 0.0))
    eq_high_db = float(eff.get("eq_high_db", 0.0))
    if abs(eq_low_db) > 0.2:
        x = _fft_shelf_filter(x, sr, 220.0, eq_low_db, low=True)
    if abs(eq_high_db) > 0.2:
        x = _fft_shelf_filter(x, sr, 4500.0, eq_high_db, low=False)

    width = float(eff.get("stereo_width", 1.0))
    if abs(width - 1.0) > 0.02:
        mid = 0.5 * (x[:, 0] + x[:, 1])
        side = 0.5 * (x[:, 0] - x[:, 1]) * width
        x[:, 0] = mid + side
        x[:, 1] = mid - side

    delay_mix = max(0.0, min(0.6, float(eff.get("delay_mix", 0.0))))
    delay_ms = max(40.0, min(800.0, float(eff.get("delay_ms", 260.0))))
    if delay_mix > 0.01:
        d_samples = int(delay_ms * sr / 1000.0)
        if d_samples < len(x):
            delayed = np.zeros_like(x)
            delayed[d_samples:] = x[:-d_samples] * 0.65
            x = x + delay_mix * delayed[:, ::-1]

    reverb_mix = max(0.0, min(0.65, float(eff.get("reverb_mix", 0.0))))
    if reverb_mix > 0.01:
        wet = np.zeros_like(x)
        taps_ms = (23, 37, 53, 79, 113, 157)
        for idx, ms in enumerate(taps_ms):
            d = int(ms * sr / 1000.0)
            if d < len(x):
                atten = 0.45 * (0.72**idx)
                wet[d:, 0] += x[:-d, idx % 2] * atten
                wet[d:, 1] += x[:-d, (idx + 1) % 2] * atten
        x = (1.0 - 0.3 * reverb_mix) * x + reverb_mix * wet

    comp = float(eff.get("compression", 0.2))
    if comp > 0.05:
        drive = 1.0 + comp * 2.2
        x = np.tanh(x * drive) / math.tanh(drive)

    fade_in_s = max(0.0, float(eff.get("fade_in_s", 0.0)))
    fade_out_s = max(0.0, float(eff.get("fade_out_s", 0.0)))
    if fade_in_s > 0.01:
        fn = min(len(x), int(fade_in_s * sr))
        x[:fn] *= np.linspace(0.0, 1.0, fn, dtype=np.float32)[:, None]
    if fade_out_s > 0.01:
        fn = min(len(x), int(fade_out_s * sr))
        x[-fn:] *= np.linspace(1.0, 0.0, fn, dtype=np.float32)[:, None]

    if eff.get("normalize", True):
        peak = float(np.max(np.abs(x)))
        if peak > 1e-5:
            x = x * (0.91 / peak)

    return np.clip(x, -0.99, 0.99).astype(np.float32)


def process_audio_pitch_tempo(
    data: bytes,
    pitch_semitones: float = 0.0,
    tempo_factor: float = 1.0,
    effects: dict[str, Any] | None = None,
) -> tuple[bytes, dict[str, Any]]:
    """Run FFmpeg (or pure NumPy resampling fallback) pitch/tempo + DSP mastering chain."""
    ffmpeg = _find_ffmpeg()
    if ffmpeg and (abs(pitch_semitones) > 0.05 or abs(tempo_factor - 1.0) > 0.01):
        with tempfile.NamedTemporaryFile(suffix=".input", delete=False) as f_in:
            f_in.write(data)
            in_path = f_in.name
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f_out:
            out_path = f_out.name
        try:
            pitch_ratio = 2.0 ** (pitch_semitones / 12.0)
            atempo = max(0.5, min(2.0, tempo_factor / pitch_ratio))
            filt = f"asetrate={SAMPLE_RATE}*{pitch_ratio:.5f},aresample={SAMPLE_RATE},atempo={atempo:.5f}"
            proc = subprocess.run(
                [ffmpeg, "-y", "-i", in_path, "-af", filt, "-ar", str(SAMPLE_RATE), "-ac", "2", out_path],
                capture_output=True,
                timeout=90,
            )
            if proc.returncode == 0:
                with open(out_path, "rb") as fh:
                    audio, sr = decode_audio_bytes(fh.read(), target_sr=SAMPLE_RATE, mono=False)
            else:
                audio, sr = decode_audio_bytes(data, target_sr=SAMPLE_RATE, mono=False)
        finally:
            for p in (in_path, out_path):
                if os.path.exists(p):
                    os.unlink(p)
    else:
        audio, sr = decode_audio_bytes(data, target_sr=SAMPLE_RATE, mono=False)
        if abs(pitch_semitones) > 0.05:
            ratio = 2.0 ** (pitch_semitones / 12.0)
            audio = _resample_linear_or_poly(audio, int(sr * ratio), sr)

    processed = apply_mastering_chain(audio, sr=sr, effects=effects)
    metrics = analyze_audio_metrics(processed, sr)
    return encode_wav_bytes(processed, sr), metrics

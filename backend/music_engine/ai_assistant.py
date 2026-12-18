"""AI Music Composer, Arranger & Copilot (Hybrid: Algorithmic Music Theory + Optional Gemini API)."""

from __future__ import annotations

import json
import os
import random
import re
from typing import Any

import httpx

from backend.music_engine.midi_processor import (
    NOTE_NAMES,
    NOTE_TO_PC,
    SCALES,
    chord_pitches,
    humanize_notes,
    snap_pitch_to_scale,
)

GENRE_PRESETS: dict[str, dict[str, Any]] = {
    "lofi": {
        "bpm": 82,
        "key": "C",
        "scale": "minor",
        "chords": [(0, "min", True), (8, "maj", True), (5, "min", True), (7, "min", True)],
        "instruments": ["electric_piano", "acoustic_bass", "drums", "flutes"],
        "drum_style": "lofi",
    },
    "pop": {
        "bpm": 116,
        "key": "C",
        "scale": "major",
        "chords": [(0, "maj", False), (7, "maj", False), (9, "min", False), (5, "maj", False)],
        "instruments": ["acoustic_piano", "electric_bass", "drums", "clean_electric_guitar", "synth_lead"],
        "drum_style": "pop",
    },
    "ballad": {
        "bpm": 74,
        "key": "G",
        "scale": "major",
        "chords": [(0, "maj", False), (7, "maj", False), (9, "min", True), (5, "maj", True)],
        "instruments": ["acoustic_piano", "string_ensemble", "acoustic_bass", "drums"],
        "drum_style": "ballad",
    },
    "edm": {
        "bpm": 128,
        "key": "A",
        "scale": "minor",
        "chords": [(0, "min", False), (8, "maj", False), (3, "maj", False), (10, "maj", False)],
        "instruments": ["synth_lead", "synth_pad", "electric_bass", "drums"],
        "drum_style": "four_on_floor",
    },
    "trap": {
        "bpm": 140,
        "key": "D",
        "scale": "harmonic_minor",
        "chords": [(0, "min", False), (8, "maj", False), (7, "maj", False), (0, "min", False)],
        "instruments": ["synth_pad", "chromatic_percussion", "electric_bass", "drums"],
        "drum_style": "trap",
    },
    "jazz": {
        "bpm": 108,
        "key": "F",
        "scale": "dorian",
        "chords": [(2, "min", True), (7, "maj", True), (0, "maj", True), (9, "min", True)],
        "instruments": ["electric_piano", "acoustic_bass", "tenor_sax", "drums"],
        "drum_style": "swing",
    },
    "rock": {
        "bpm": 124,
        "key": "E",
        "scale": "pentatonic_minor",
        "chords": [(0, "min", False), (10, "maj", False), (8, "maj", False), (7, "maj", False)],
        "instruments": ["distorted_electric_guitar", "electric_bass", "drums", "organ"],
        "drum_style": "rock",
    },
    "orchestral": {
        "bpm": 96,
        "key": "D",
        "scale": "minor",
        "chords": [(0, "min", False), (8, "maj", False), (5, "min", False), (7, "maj", False)],
        "instruments": ["string_ensemble", "brass_section", "french_horn", "timpani", "cello"],
        "drum_style": "epic",
    },
}


def _infer_genre_from_prompt(prompt: str) -> str:
    p = prompt.lower()
    if any(k in p for k in ("lofi", "lo-fi", "chill", "study", "mưa", "ngủ", "nhẹ nhàng")):
        return "lofi"
    if any(k in p for k in ("edm", "house", "dance", "club", "dj", "remix", "synthwave")):
        return "edm"
    if any(k in p for k in ("trap", "hiphop", "hip-hop", "rap", "drill")):
        return "trap"
    if any(k in p for k in ("jazz", "blues", "swing", "sax", "cafe")):
        return "jazz"
    if any(k in p for k in ("rock", "metal", "guitar", "punk")):
        return "rock"
    if any(k in p for k in ("epic", "orchestra", "giao hưởng", "trailer", "phim", "violin")):
        return "orchestral"
    if any(k in p for k in ("ballad", "buồn", "sad", "bolero", "tình cảm", "acoustic")):
        return "ballad"
    return "pop"


async def _try_gemini_plan(prompt: str, api_key: str | None) -> dict[str, Any] | None:
    key = api_key or os.environ.get("GEMINI_API_KEY")
    if not key:
        return None
    sys_prompt = (
        "You are a music theory & arrangement engine. Given a user music prompt, "
        "respond ONLY with valid JSON: "
        '{"title": str, "genre": "lofi|pop|ballad|edm|trap|jazz|rock|orchestral", '
        '"bpm": int, "key": "C|C#|D|D#|E|F|F#|G|G#|A|A#|B", '
        '"scale": "major|minor|dorian|harmonic_minor|pentatonic_minor", '
        '"explanation": str}'
    )
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key={key}"
    body = {
        "contents": [{"parts": [{"text": f"{sys_prompt}\n\nUser prompt: {prompt}"}]}],
        "generationConfig": {"temperature": 0.6, "responseMimeType": "application/json"},
    }
    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.post(url, json=body)
            if resp.status_code != 200:
                return None
            data = resp.json()
            text = data["candidates"][0]["content"]["parts"][0]["text"]
            return json.loads(text)
    except Exception:
        return None


def _build_drum_bar(bar_idx: int, bar_start: float, beat_sec: float, style: str, beats_per_bar: int) -> list[dict[str, Any]]:
    notes: list[dict[str, Any]] = []

    def hit(beat_pos: float, pitch: int, vel: int):
        t = bar_start + beat_pos * beat_sec
        notes.append(
            {
                "pitch": pitch,
                "start": round(t, 4),
                "end": round(t + 0.12, 4),
                "instrument": "drums",
                "velocity": vel,
            }
        )

    if style == "four_on_floor":
        for b in range(beats_per_bar):
            hit(b, 36, 112)
            hit(b + 0.5, 42, 84)
            if b in (1, 3):
                hit(b, 38, 102)
    elif style == "trap":
        hit(0.0, 36, 115)
        hit(1.75, 36, 98)
        hit(2.5, 36, 108)
        hit(2.0, 38, 108)
        for step in range(beats_per_bar * 2):
            hit(step * 0.5, 42, 76 if step % 2 == 0 else 62)
        if bar_idx % 2 == 1:
            hit(3.25, 42, 72)
            hit(3.5, 42, 78)
            hit(3.75, 42, 84)
    elif style == "epic":
        hit(0.0, 36, 118)
        hit(2.0, 36, 105)
        hit(1.0, 45, 92)
        hit(3.0, 45, 96)
        if bar_idx % 4 == 0:
            hit(0.0, 49, 110)
    elif style == "lofi":
        hit(0.0, 36, 95)
        hit(1.5, 36, 80)
        hit(1.0, 38, 88)
        hit(3.0, 38, 90)
        for b in range(beats_per_bar):
            hit(b, 42, 68)
            hit(b + 0.58, 42, 56)  # subtle swing
    else:
        # pop / rock / ballad / swing
        hit(0.0, 36, 105)
        if beats_per_bar >= 4:
            hit(1.0, 38, 95)
            hit(2.0, 36, 96)
            hit(2.5, 36, 82)
            hit(3.0, 38, 98)
        for step in range(beats_per_bar * 2):
            hit(step * 0.5, 42, 78 if step % 2 == 0 else 64)
        if bar_idx % 4 == 0:
            hit(0.0, 49, 98)

    return notes


async def generate_ai_composition(
    *,
    prompt: str = "",
    genre: str | None = None,
    bpm: float | None = None,
    musical_key: str | None = None,
    scale_type: str | None = None,
    bars: int = 16,
    beats_per_bar: int = 4,
    instruments: list[str] | None = None,
    complexity: str = "standard",
    use_llm: bool = False,
    gemini_api_key: str | None = None,
    seed: int | None = None,
) -> dict[str, Any]:
    """Compose a full multi-track arrangement from prompt + parameters."""
    llm_plan = await _try_gemini_plan(prompt, gemini_api_key) if (use_llm and prompt.strip()) else None

    resolved_genre = (genre or (llm_plan or {}).get("genre") or _infer_genre_from_prompt(prompt)).lower()
    if resolved_genre not in GENRE_PRESETS:
        resolved_genre = "pop"
    preset = GENRE_PRESETS[resolved_genre]

    # Parse explicit BPM from prompt if any
    bpm_match = re.search(r"(\d{2,3})\s*bpm", prompt.lower())
    resolved_bpm = float(
        bpm
        or (int(bpm_match.group(1)) if bpm_match else None)
        or (llm_plan or {}).get("bpm")
        or preset["bpm"]
    )
    resolved_bpm = max(55.0, min(200.0, resolved_bpm))
    resolved_key = musical_key or (llm_plan or {}).get("key") or preset["key"]
    if resolved_key not in NOTE_TO_PC:
        resolved_key = "C"
    resolved_scale = scale_type or (llm_plan or {}).get("scale") or preset["scale"]
    if resolved_scale not in SCALES:
        resolved_scale = "major"

    inst_list = list(instruments) if instruments else list(preset["instruments"])
    if not inst_list:
        inst_list = ["acoustic_piano", "electric_bass", "drums"]

    bars = max(4, min(64, int(bars)))
    beats_per_bar = max(2, min(7, int(beats_per_bar)))
    beat_sec = 60.0 / resolved_bpm
    bar_sec = beat_sec * beats_per_bar

    rng = random.Random(seed if seed is not None else hash(prompt + resolved_genre + str(resolved_bpm)) & 0xFFFFFFFF)
    key_pc = NOTE_TO_PC[resolved_key]
    scale_intervals = SCALES[resolved_scale]
    chords = preset["chords"]

    notes: list[dict[str, Any]] = []

    # Assign musical roles to selected instruments
    has_drums = "drums" in inst_list
    bass_inst = next((i for i in inst_list if "bass" in i or i in ("contrabass", "tuba")), None)
    pad_inst = next((i for i in inst_list if i in ("synth_pad", "synth_strings", "string_ensemble", "organ")), None)
    chord_inst = next(
        (i for i in inst_list if i in ("acoustic_piano", "electric_piano", "clean_electric_guitar", "acoustic_guitar", "distorted_electric_guitar")),
        None,
    )
    melody_inst = next(
        (i for i in inst_list if i not in ("drums", bass_inst, pad_inst)),
        chord_inst or next((i for i in inst_list if i != "drums"), "acoustic_piano"),
    )
    if chord_inst is None and melody_inst not in (bass_inst, pad_inst):
        chord_inst = melody_inst

    # Build a memorable 4-bar motif for melody
    motif_steps = [0, 2, 4, 3, 5, 4, 2, 1]
    rng.shuffle(motif_steps)

    for bar_idx in range(bars):
        bar_start = bar_idx * bar_sec
        degree_offset, quality, seventh = chords[bar_idx % len(chords)]
        chord_root_pc = (key_pc + degree_offset) % 12
        chord_notes = chord_pitches(chord_root_pc, quality=quality, octave=4, seventh=seventh)

        # 1. Drums
        if has_drums:
            notes.extend(_build_drum_bar(bar_idx, bar_start, beat_sec, preset["drum_style"], beats_per_bar))

        # 2. Bassline
        if bass_inst:
            bass_root = 36 + chord_root_pc
            if bass_root > 47:
                bass_root -= 12
            bass_fifth = bass_root + 7
            pattern = [0.0, 1.5, 2.0, 3.0] if complexity != "simple" else [0.0, 2.0]
            for idx_b, b_pos in enumerate(pattern):
                if b_pos >= beats_per_bar:
                    continue
                pitch = bass_root if idx_b != 2 else (bass_fifth if bar_idx % 2 == 0 else bass_root + 12)
                dur = 0.85 * beat_sec if complexity == "simple" else 0.45 * beat_sec
                notes.append(
                    {
                        "pitch": pitch,
                        "start": round(bar_start + b_pos * beat_sec, 4),
                        "end": round(bar_start + b_pos * beat_sec + dur, 4),
                        "instrument": bass_inst,
                        "velocity": 96 if idx_b == 0 else 84,
                    }
                )

        # 3. Pad / Strings sustain
        if pad_inst:
            for p in chord_notes[:3]:
                notes.append(
                    {
                        "pitch": p,
                        "start": round(bar_start, 4),
                        "end": round(bar_start + bar_sec * 0.96, 4),
                        "instrument": pad_inst,
                        "velocity": 72,
                    }
                )

        # 4. Chord comping / Arp
        if chord_inst:
            if resolved_genre in ("lofi", "ballad", "pop"):
                comp_beats = [0.0, 2.0] if complexity == "simple" else [0.0, 1.5, 2.5, 3.5]
                for cb in comp_beats:
                    if cb >= beats_per_bar:
                        continue
                    for p in chord_notes:
                        notes.append(
                            {
                                "pitch": p,
                                "start": round(bar_start + cb * beat_sec, 4),
                                "end": round(bar_start + (cb + 0.75) * beat_sec, 4),
                                "instrument": chord_inst,
                                "velocity": 82,
                            }
                        )
            else:
                # Arpeggiated comping
                for step in range(beats_per_bar * 2):
                    p = chord_notes[step % len(chord_notes)]
                    notes.append(
                        {
                            "pitch": p,
                            "start": round(bar_start + step * 0.5 * beat_sec, 4),
                            "end": round(bar_start + (step + 0.85) * 0.5 * beat_sec, 4),
                            "instrument": chord_inst,
                            "velocity": 80,
                        }
                    )

        # 5. Expressive Melody (leaves breathing space on bar 4/8)
        if melody_inst and not (bar_idx == 0 and bars >= 8):
            step_count = 4 if complexity == "simple" else (6 if complexity == "standard" else 8)
            for si in range(step_count):
                if rng.random() < 0.18:
                    continue
                b_pos = (si / step_count) * beats_per_bar
                deg = motif_steps[(bar_idx * 3 + si) % len(motif_steps)]
                octave_shift = 12 * (deg // len(scale_intervals))
                raw_pitch = 72 + key_pc + scale_intervals[deg % len(scale_intervals)] + octave_shift
                if si == 0:
                    # Anchor bar start onto a chord tone
                    raw_pitch = chord_notes[bar_idx % len(chord_notes)] + 12
                pitch = snap_pitch_to_scale(max(55, min(92, raw_pitch)), resolved_key, resolved_scale)
                dur_b = (beats_per_bar / step_count) * (1.2 if si == step_count - 1 else 0.85)
                notes.append(
                    {
                        "pitch": pitch,
                        "start": round(bar_start + b_pos * beat_sec, 4),
                        "end": round(min(bar_start + bar_sec, bar_start + (b_pos + dur_b) * beat_sec), 4),
                        "instrument": melody_inst,
                        "velocity": rng.randint(84, 108),
                    }
                )

    notes = humanize_notes(notes, timing_jitter_ms=9.0, velocity_jitter=8, seed=42)
    notes.sort(key=lambda x: (x["start"], x["pitch"]))

    title = (llm_plan or {}).get("title") or (
        f"{resolved_genre.upper()} {resolved_key} {resolved_scale.title()}"
    )
    explanation = (llm_plan or {}).get("explanation") or (
        f"Đã phối khí {bars} ô nhịp phong cách {resolved_genre.upper()} ở {resolved_bpm:.0f} BPM, "
        f"giọng {resolved_key} {resolved_scale} với {len(set(n['instrument'] for n in notes))} nhạc cụ."
    )

    return {
        "title": title,
        "genre": resolved_genre,
        "bpm": resolved_bpm,
        "beats_per_bar": beats_per_bar,
        "musical_key": resolved_key,
        "scale_type": resolved_scale,
        "duration_s": round(bars * bar_sec, 2),
        "instruments": sorted({n["instrument"] for n in notes}),
        "notes": notes,
        "explanation": explanation,
        "used_llm": llm_plan is not None,
    }


def analyze_and_advise(
    notes: list[dict[str, Any]],
    *,
    bpm: float = 120.0,
    musical_key: str = "C",
    scale_type: str = "major",
    question: str = "",
) -> dict[str, Any]:
    """AI Copilot: inspect current MIDI arrangement and generate musical advice + optional auto-mix."""
    if not notes:
        return {
            "reply": "Dự án hiện chưa có nốt nhạc nào. Bạn có thể dùng **Tạo nhạc AI**, **Ghi âm/Upload audio để chuyển sang MIDI**, hoặc vẽ trực tiếp nốt trên Piano Roll!",
            "metrics": {"note_count": 0, "instruments": []},
            "suggested_mix": {},
        }

    insts = sorted({n["instrument"] for n in notes})
    pitches = [int(n["pitch"]) for n in notes if n.get("instrument") != "drums"]
    duration_s = max(float(n["end"]) for n in notes)
    density = len(notes) / max(1.0, duration_s)

    # Auto-mix recommendation by role
    suggested_mix: dict[str, dict[str, Any]] = {}
    for inst in insts:
        if inst == "drums":
            suggested_mix[inst] = {"volume": 0.95, "pan": 0.0}
        elif "bass" in inst or inst == "contrabass":
            suggested_mix[inst] = {"volume": 0.9, "pan": 0.0}
        elif inst in ("synth_pad", "string_ensemble", "synth_strings"):
            suggested_mix[inst] = {"volume": 0.65, "pan": -0.2}
        elif "guitar" in inst:
            suggested_mix[inst] = {"volume": 0.78, "pan": 0.3}
        elif inst in ("acoustic_piano", "electric_piano"):
            suggested_mix[inst] = {"volume": 0.82, "pan": -0.15}
        else:
            suggested_mix[inst] = {"volume": 0.88, "pan": 0.1}

    pitch_min = NOTE_NAMES[min(pitches) % 12] + str(min(pitches) // 12 - 1) if pitches else "N/A"
    pitch_max = NOTE_NAMES[max(pitches) % 12] + str(max(pitches) // 12 - 1) if pitches else "N/A"

    q_lower = question.lower()
    if any(k in q_lower for k in ("hòa âm", "hợp âm", "chord", "tiến trình")):
        reply = (
            f"Với giọng **{musical_key} {scale_type}** ở **{bpm:.0f} BPM**, bạn có thể thử tiến trình hợp âm giàu cảm xúc: "
            f"`I - V - vi - IV` hoặc `ii7 - V7 - Imaj7` để tạo cao trào mượt mà. "
            f"Dải cao độ hiện tại trải từ `{pitch_min}` đến `{pitch_max}`."
        )
    elif any(k in q_lower for k in ("mix", "âm lượng", "eq", "master", "reverb")):
        reply = (
            f"Phân tích bản phối ({len(insts)} nhạc cụ, mật độ {density:.1f} nốt/giây): "
            f"Hãy giữ **Bass & Kick** ở trung tâm (`pan = 0`), giảm nhẹ pad/strings xuống `65%` để nhường không gian cho Lead/Piano, "
            f"cắt bớt dải trầm ở các nhạc cụ giai điệu và thêm ~18% Reverb cho chiều sâu. Bạn có thể bấm **Áp dụng Auto-Mix** ngay!"
        )
    else:
        missing = []
        if "drums" not in insts:
            missing.append("Drum Kit (nhịp trống)")
        if not any("bass" in i for i in insts):
            missing.append("Electric/Acoustic Bass (nền trầm)")
        missing_txt = f" Gợi ý bổ sung: {', '.join(missing)} để bản phối đầy đặn hơn." if missing else " Cấu trúc dải tần (Trống/Bass/Hòa âm) đã khá cân bằng."
        reply = (
            f"Bản nhạc có **{len(notes)} nốt** ({duration_s:.1f}s, {bpm:.0f} BPM, giọng {musical_key} {scale_type}) "
            f"trên {len(insts)} track ({', '.join(insts)}). Mật độ nốt đạt **{density:.1f} nốt/giây**.{missing_txt}"
        )

    return {
        "reply": reply,
        "metrics": {
            "note_count": len(notes),
            "duration_s": round(duration_s, 2),
            "density_nps": round(density, 2),
            "pitch_range": f"{pitch_min} - {pitch_max}",
            "instruments": insts,
        },
        "suggested_mix": suggested_mix,
    }

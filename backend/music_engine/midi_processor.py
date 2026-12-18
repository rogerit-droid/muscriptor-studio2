"""Symbolic music & MIDI processing algorithms (quantize, swing, humanize, scales, chords, mido I/O)."""

from __future__ import annotations

import io
import math
import random
from collections import defaultdict
from typing import Any

import mido
import numpy as np

from backend.music_engine.mt3_vocab import MT3_INSTRUMENT_GM_PROGRAM

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
NOTE_TO_PC = {name: i for i, name in enumerate(NOTE_NAMES)}
NOTE_TO_PC.update({"Db": 1, "Eb": 3, "Gb": 6, "Ab": 8, "Bb": 10})

SCALES: dict[str, list[int]] = {
    "major": [0, 2, 4, 5, 7, 9, 11],
    "minor": [0, 2, 3, 5, 7, 8, 10],
    "harmonic_minor": [0, 2, 3, 5, 7, 8, 11],
    "dorian": [0, 2, 3, 5, 7, 9, 10],
    "phrygian": [0, 1, 3, 5, 7, 8, 10],
    "lydian": [0, 2, 4, 6, 7, 9, 11],
    "mixolydian": [0, 2, 4, 5, 7, 9, 10],
    "pentatonic_major": [0, 2, 4, 7, 9],
    "pentatonic_minor": [0, 3, 5, 7, 10],
    "blues": [0, 3, 5, 6, 7, 10],
    "japanese": [0, 2, 3, 7, 8],
}


def scale_pitch_classes(root: str = "C", scale_type: str = "major") -> set[int]:
    pc = NOTE_TO_PC.get(root, 0)
    intervals = SCALES.get(scale_type, SCALES["major"])
    return {(pc + i) % 12 for i in intervals}


def snap_pitch_to_scale(pitch: int, root: str = "C", scale_type: str = "major") -> int:
    allowed = scale_pitch_classes(root, scale_type)
    if pitch % 12 in allowed:
        return pitch
    for offset in (1, -1, 2, -2):
        cand = pitch + offset
        if 0 <= cand <= 127 and (cand % 12) in allowed:
            return cand
    return pitch


def chord_pitches(
    root_pc: int,
    quality: str = "maj",
    octave: int = 4,
    seventh: bool = False,
) -> list[int]:
    base = 12 * (octave + 1) + (root_pc % 12)
    if quality == "min":
        intervals = [0, 3, 7] + ([10] if seventh else [])
    elif quality == "dim":
        intervals = [0, 3, 6] + ([9] if seventh else [])
    elif quality == "sus2":
        intervals = [0, 2, 7]
    elif quality == "sus4":
        intervals = [0, 5, 7]
    else:
        intervals = [0, 4, 7] + ([11] if seventh else [])
    return [min(127, max(0, base + iv)) for iv in intervals]


def quantize_notes(
    notes: list[dict[str, Any]],
    bpm: float = 120.0,
    subdivision: int = 4,
    strength: float = 1.0,
    swing: float = 0.0,
    fill_gaps_beats: float = 0.0,
    trim_leading_bars: bool = False,
    beats_per_bar: int = 4,
) -> list[dict[str, Any]]:
    """Quantize, swing, gap-fill, and optionally trim leading empty bars."""
    if not notes:
        return []
    beat_sec = 60.0 / max(20.0, min(400.0, bpm))
    step_sec = beat_sec / max(1, subdivision)
    strength = max(0.0, min(1.0, strength))
    swing = max(0.0, min(0.5, swing))

    out: list[dict[str, Any]] = []
    for n in notes:
        start = float(n["start"])
        end = float(n["end"])
        dur = max(0.04, end - start)

        idx = round(start / step_sec)
        target_start = idx * step_sec
        # Swing shifts odd eighth/sixteenth subdivisions slightly late
        if swing > 0 and idx % 2 == 1:
            target_start += step_sec * swing * 0.65

        new_start = max(0.0, start + strength * (target_start - start))

        end_idx = max(idx + 1, round((new_start + dur) / step_sec))
        target_end = end_idx * step_sec
        new_end = max(new_start + 0.04, end + strength * (target_end - end))

        copy = dict(n)
        copy["start"] = round(new_start, 4)
        copy["end"] = round(new_end, 4)
        out.append(copy)

    # Sort & trim overlapping same-pitch notes per instrument
    out.sort(key=lambda x: (x["start"], x["pitch"]))
    by_inst_pitch: dict[tuple[str, int], list[dict[str, Any]]] = defaultdict(list)
    for n in out:
        by_inst_pitch[(n["instrument"], int(n["pitch"]))].append(n)

    for key, group in by_inst_pitch.items():
        for i in range(len(group) - 1):
            if group[i]["end"] > group[i + 1]["start"]:
                group[i]["end"] = max(group[i]["start"] + 0.03, group[i + 1]["start"] - 0.01)

    # Fill short rests per instrument
    if fill_gaps_beats > 0:
        max_gap_sec = fill_gaps_beats * beat_sec
        by_inst: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for n in out:
            by_inst[n["instrument"]].append(n)
        for inst, group in by_inst.items():
            if inst == "drums":
                continue
            group.sort(key=lambda x: x["start"])
            for i in range(len(group) - 1):
                gap = group[i + 1]["start"] - group[i]["end"]
                if 0 < gap <= max_gap_sec:
                    group[i]["end"] = group[i + 1]["start"]

    # Trim leading empty bars
    if trim_leading_bars and out:
        bar_sec = beat_sec * max(1, beats_per_bar)
        earliest = min(n["start"] for n in out)
        bars_to_drop = int(earliest // bar_sec)
        if bars_to_drop > 0:
            shift = bars_to_drop * bar_sec
            for n in out:
                n["start"] = round(max(0.0, n["start"] - shift), 4)
                n["end"] = round(max(n["start"] + 0.04, n["end"] - shift), 4)

    return out


def humanize_notes(
    notes: list[dict[str, Any]],
    timing_jitter_ms: float = 12.0,
    velocity_jitter: int = 12,
    seed: int | None = None,
) -> list[dict[str, Any]]:
    """Add subtle human-like timing and velocity expressiveness."""
    rng = random.Random(seed)
    jitter_s = max(0.0, timing_jitter_ms) / 1000.0
    out: list[dict[str, Any]] = []
    for n in notes:
        copy = dict(n)
        dur = max(0.04, float(n["end"]) - float(n["start"]))
        dt = rng.uniform(-jitter_s, jitter_s)
        new_start = max(0.0, float(n["start"]) + dt)
        copy["start"] = round(new_start, 4)
        copy["end"] = round(new_start + dur, 4)
        vel = int(n.get("velocity", 92))
        copy["velocity"] = max(25, min(127, vel + rng.randint(-velocity_jitter, velocity_jitter)))
        out.append(copy)
    return out


def transpose_notes(
    notes: list[dict[str, Any]],
    semitones: int,
    *,
    snap_root: str | None = None,
    snap_scale: str | None = None,
    skip_drums: bool = True,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for n in notes:
        copy = dict(n)
        if skip_drums and copy.get("instrument") == "drums":
            out.append(copy)
            continue
        p = max(0, min(127, int(copy["pitch"]) + int(semitones)))
        if snap_root and snap_scale:
            p = snap_pitch_to_scale(p, snap_root, snap_scale)
        copy["pitch"] = p
        out.append(copy)
    return out


def notes_to_midi_bytes(
    notes: list[dict[str, Any]],
    bpm: float = 120.0,
    beats_per_bar: int = 4,
    ticks_per_beat: int = 480,
) -> bytes:
    """Serialize note list to a Standard MIDI File (Type 1) using `mido`."""
    mid = mido.MidiFile(type=1, ticks_per_beat=ticks_per_beat)
    tempo = mido.bpm2tempo(max(20.0, min(400.0, bpm)))

    # Meta track
    meta_track = mido.MidiTrack()
    meta_track.append(mido.MetaMessage("set_tempo", tempo=tempo, time=0))
    meta_track.append(
        mido.MetaMessage("time_signature", numerator=beats_per_bar, denominator=4, time=0)
    )
    meta_track.append(mido.MetaMessage("end_of_track", time=0))
    mid.tracks.append(meta_track)

    by_inst: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for n in notes:
        by_inst[n.get("instrument", "acoustic_piano")].append(n)

    # Assign channels (skip channel 9 which is GM drums)
    melodic_channels = [c for c in range(16) if c != 9]
    melodic_idx = 0

    for inst, inst_notes in by_inst.items():
        track = mido.MidiTrack()
        track.append(mido.MetaMessage("track_name", name=inst, time=0))
        if inst == "drums":
            ch = 9
        else:
            ch = melodic_channels[melodic_idx % len(melodic_channels)]
            melodic_idx += 1
            program = MT3_INSTRUMENT_GM_PROGRAM.get(inst, 0)
            track.append(mido.Message("program_change", channel=ch, program=program, time=0))

        raw_events: list[tuple[int, int, mido.Message]] = []
        for n in inst_notes:
            start_tick = max(0, int(round(mido.second2tick(float(n["start"]), ticks_per_beat, tempo))))
            end_tick = max(
                start_tick + 12,
                int(round(mido.second2tick(float(n["end"]), ticks_per_beat, tempo))),
            )
            pitch = max(0, min(127, int(n["pitch"])))
            vel = max(1, min(127, int(n.get("velocity", 95))))
            raw_events.append((start_tick, 1, mido.Message("note_on", channel=ch, note=pitch, velocity=vel)))
            raw_events.append((end_tick, 0, mido.Message("note_off", channel=ch, note=pitch, velocity=0)))

        raw_events.sort(key=lambda item: (item[0], item[1]))
        prev_tick = 0
        for tick, _, msg in raw_events:
            delta = max(0, tick - prev_tick)
            msg.time = delta
            track.append(msg)
            prev_tick = tick
        track.append(mido.MetaMessage("end_of_track", time=0))
        mid.tracks.append(track)

    buf = io.BytesIO()
    mid.save(file=buf)
    return buf.getvalue()


def midi_bytes_to_notes(midi_bytes: bytes) -> tuple[list[dict[str, Any]], float, int]:
    """Parse a MIDI file into `(notes, bpm, beats_per_bar)`."""
    mid = mido.MidiFile(file=io.BytesIO(midi_bytes))
    program_to_inst = {prog: name for name, prog in MT3_INSTRUMENT_GM_PROGRAM.items()}

    bpm = 120.0
    beats_per_bar = 4
    tempo = mido.bpm2tempo(120.0)
    channel_programs: dict[int, int] = {}
    notes: list[dict[str, Any]] = []
    open_notes: dict[tuple[int, int], tuple[float, int, str]] = {}

    # Merge tracks to track absolute time accurately across tempo changes
    merged = mido.merge_tracks(mid.tracks)
    abs_time = 0.0
    for msg in merged:
        if msg.time:
            abs_time += mido.tick2second(msg.time, mid.ticks_per_beat, tempo)
        if msg.type == "set_tempo":
            tempo = msg.tempo
            bpm = round(mido.tempo2bpm(tempo), 1)
        elif msg.type == "time_signature":
            beats_per_bar = msg.numerator
        elif msg.type == "program_change":
            channel_programs[msg.channel] = msg.program
        elif msg.type == "note_on" and msg.velocity > 0:
            inst = "drums" if msg.channel == 9 else program_to_inst.get(channel_programs.get(msg.channel, 0), "acoustic_piano")
            key = (msg.channel, msg.note)
            if key in open_notes:
                s_t, vel, s_inst = open_notes.pop(key)
                notes.append(
                    {
                        "pitch": msg.note,
                        "start": round(s_t, 4),
                        "end": round(max(s_t + 0.04, abs_time), 4),
                        "instrument": s_inst,
                        "velocity": vel,
                    }
                )
            open_notes[key] = (abs_time, msg.velocity, inst)
        elif msg.type == "note_off" or (msg.type == "note_on" and msg.velocity == 0):
            key = (msg.channel, msg.note)
            if key in open_notes:
                s_t, vel, s_inst = open_notes.pop(key)
                notes.append(
                    {
                        "pitch": msg.note,
                        "start": round(s_t, 4),
                        "end": round(max(s_t + 0.05, abs_time), 4),
                        "instrument": s_inst,
                        "velocity": vel,
                    }
                )

    for (ch, pitch), (s_t, vel, s_inst) in open_notes.items():
        notes.append(
            {
                "pitch": pitch,
                "start": round(s_t, 4),
                "end": round(s_t + 0.25, 4),
                "instrument": s_inst,
                "velocity": vel,
            }
        )

    notes.sort(key=lambda x: (x["start"], x["pitch"]))
    return notes, bpm, beats_per_bar

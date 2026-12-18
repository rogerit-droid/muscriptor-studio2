"""Multi-format music exporter: MIDI, WAV, MP3, FLAC, OGG, M4A, MusicXML, PDF Sheet Music, JSON/JSONL, ZIP Stems."""

from __future__ import annotations

import io
import json
import math
import os
import subprocess
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from typing import Any

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas as pdf_canvas

from backend.music_engine.audio_dsp import (
    SAMPLE_RATE,
    _find_ffmpeg,
    apply_mastering_chain,
    encode_wav_bytes,
    synthesize_notes_to_stereo,
)
from backend.music_engine.midi_processor import NOTE_NAMES, notes_to_midi_bytes
from backend.music_engine.mt3_vocab import INSTRUMENT_LABELS, MT3_INSTRUMENT_GM_PROGRAM

DIVISIONS = 480  # MusicXML ticks per quarter note


def _pitch_to_step_alter_octave(pitch: int) -> tuple[str, int, int]:
    """Convert MIDI pitch (0..127) into `(step, alter, octave)` for MusicXML/PDF."""
    octave = (pitch // 12) - 1
    pc = pitch % 12
    table = {
        0: ("C", 0),
        1: ("C", 1),
        2: ("D", 0),
        3: ("D", 1),
        4: ("E", 0),
        5: ("F", 0),
        6: ("F", 1),
        7: ("G", 0),
        8: ("G", 1),
        9: ("A", 0),
        10: ("A", 1),
        11: ("B", 0),
    }
    step, alter = table[pc]
    return step, alter, octave


def _encode_audio_via_ffmpeg(wav_bytes: bytes, target_fmt: str, title: str = "", artist: str = "") -> tuple[bytes, str]:
    """Convert PCM WAV bytes to MP3, FLAC, OGG, or M4A using FFmpeg."""
    ext = target_fmt.lower().lstrip(".")
    mime_map = {
        "mp3": "audio/mpeg",
        "flac": "audio/flac",
        "ogg": "audio/ogg",
        "m4a": "audio/mp4",
        "wav": "audio/wav",
    }
    if ext == "wav":
        return wav_bytes, "audio/wav"

    ffmpeg = _find_ffmpeg()
    if not ffmpeg:
        raise RuntimeError(f"FFmpeg chưa sẵn sàng để xuất định dạng .{ext}")

    codec_args = {
        "mp3": ["-codec:a", "libmp3lame", "-b:a", "320k"],
        "flac": ["-codec:a", "flac", "-compression_level", "5"],
        "ogg": ["-codec:a", "libvorbis", "-q:a", "6"],
        "m4a": ["-codec:a", "aac", "-b:a", "256k"],
    }.get(ext)
    if codec_args is None:
        raise ValueError(f"Unsupported audio format: {target_fmt}")

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f_in:
        f_in.write(wav_bytes)
        in_path = f_in.name
    with tempfile.NamedTemporaryFile(suffix=f".{ext}", delete=False) as f_out:
        out_path = f_out.name

    try:
        cmd = [ffmpeg, "-y", "-i", in_path, *codec_args]
        if title:
            cmd += ["-metadata", f"title={title}"]
        if artist:
            cmd += ["-metadata", f"artist={artist}"]
        cmd += ["-metadata", "encoder=MuScriptor Studio Pro", out_path]
        proc = subprocess.run(cmd, capture_output=True, timeout=90)
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg export error: {proc.stderr.decode(errors='replace')[:300]}")
        with open(out_path, "rb") as fh:
            return fh.read(), mime_map[ext]
    finally:
        for p in (in_path, out_path):
            if os.path.exists(p):
                os.unlink(p)


def notes_to_musicxml_bytes(
    notes: list[dict[str, Any]],
    *,
    title: str = "MuScriptor Composition",
    composer: str = "MuScriptor Studio Pro",
    bpm: float = 120.0,
    beats_per_bar: int = 4,
) -> bytes:
    """Build a valid MusicXML 3.1 `score-partwise` document directly from notes."""
    root = ET.Element("score-partwise", version="3.1")
    work = ET.SubElement(root, "work")
    ET.SubElement(work, "work-title").text = title

    ident = ET.SubElement(root, "identification")
    creator = ET.SubElement(ident, "creator", type="composer")
    creator.text = composer

    by_inst: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for n in notes:
        by_inst[n.get("instrument", "acoustic_piano")].append(n)
    if not by_inst:
        by_inst["acoustic_piano"] = []

    part_list = ET.SubElement(root, "part-list")
    part_ids: list[tuple[str, str]] = []
    for idx, inst in enumerate(by_inst.keys(), start=1):
        pid = f"P{idx}"
        part_ids.append((pid, inst))
        sp = ET.SubElement(part_list, "score-part", id=pid)
        ET.SubElement(sp, "part-name").text = INSTRUMENT_LABELS.get(inst, inst)
        midi_inst = ET.SubElement(sp, "midi-instrument", id=f"{pid}-I1")
        ET.SubElement(midi_inst, "midi-channel").text = "10" if inst == "drums" else str(((idx - 1) % 15) + 1)
        ET.SubElement(midi_inst, "midi-program").text = str(MT3_INSTRUMENT_GM_PROGRAM.get(inst, 0) + 1)

    beat_sec = 60.0 / max(20.0, bpm)
    bar_beats = max(1, beats_per_bar)
    bar_div = bar_beats * DIVISIONS

    max_end_beats = max((float(n["end"]) / beat_sec for n in notes), default=bar_beats * 4)
    total_bars = max(1, math.ceil(max_end_beats / bar_beats))

    for pid, inst in part_ids:
        part_el = ET.SubElement(root, "part", id=pid)
        inst_notes = sorted(by_inst[inst], key=lambda x: (x["start"], x["pitch"]))
        is_bass = "bass" in inst or inst in ("cello", "contrabass", "tuba", "trombone")
        is_drum = inst == "drums"

        for bar_idx in range(total_bars):
            measure = ET.SubElement(part_el, "measure", number=str(bar_idx + 1))
            if bar_idx == 0:
                attr = ET.SubElement(measure, "attributes")
                ET.SubElement(attr, "divisions").text = str(DIVISIONS)
                key_el = ET.SubElement(attr, "key")
                ET.SubElement(key_el, "fifths").text = "0"
                time_el = ET.SubElement(attr, "time")
                ET.SubElement(time_el, "beats").text = str(bar_beats)
                ET.SubElement(time_el, "beat-type").text = "4"
                clef = ET.SubElement(attr, "clef")
                if is_drum:
                    ET.SubElement(clef, "sign").text = "percussion"
                    ET.SubElement(clef, "line").text = "2"
                elif is_bass:
                    ET.SubElement(clef, "sign").text = "F"
                    ET.SubElement(clef, "line").text = "4"
                else:
                    ET.SubElement(clef, "sign").text = "G"
                    ET.SubElement(clef, "line").text = "2"

                direction = ET.SubElement(measure, "direction", placement="above")
                dtype = ET.SubElement(direction, "direction-type")
                met = ET.SubElement(dtype, "metronome")
                ET.SubElement(met, "beat-unit").text = "quarter"
                ET.SubElement(met, "per-minute").text = str(round(bpm))

            bar_start_b = bar_idx * bar_beats
            bar_end_b = (bar_idx + 1) * bar_beats
            bar_notes = [
                n for n in inst_notes if bar_start_b - 0.01 <= (float(n["start"]) / beat_sec) < bar_end_b - 0.01
            ]

            cursor_div = 0
            if not bar_notes:
                note_el = ET.SubElement(measure, "note")
                ET.SubElement(note_el, "rest")
                ET.SubElement(note_el, "duration").text = str(bar_div)
                ET.SubElement(note_el, "type").text = "whole"
                continue

            # Group simultaneous notes as chords
            last_onset_div = -1
            for n in bar_notes:
                onset_b = max(0.0, (float(n["start"]) / beat_sec) - bar_start_b)
                onset_div = min(bar_div - DIVISIONS // 4, int(round(onset_b * DIVISIONS / (DIVISIONS // 4)) * (DIVISIONS // 4)))
                dur_b = max(0.25, (float(n["end"]) - float(n["start"])) / beat_sec)
                dur_div = max(DIVISIONS // 4, min(bar_div - onset_div, int(round(dur_b * DIVISIONS / (DIVISIONS // 4)) * (DIVISIONS // 4))))

                is_chord = onset_div == last_onset_div
                if not is_chord and onset_div > cursor_div:
                    gap = onset_div - cursor_div
                    rest_el = ET.SubElement(measure, "note")
                    ET.SubElement(rest_el, "rest")
                    ET.SubElement(rest_el, "duration").text = str(gap)
                    cursor_div = onset_div

                note_el = ET.SubElement(measure, "note")
                if is_chord:
                    ET.SubElement(note_el, "chord")

                step, alter, octave = _pitch_to_step_alter_octave(int(n["pitch"]))
                if is_drum:
                    unpitched = ET.SubElement(note_el, "unpitched")
                    ET.SubElement(unpitched, "display-step").text = step
                    ET.SubElement(unpitched, "display-octave").text = str(max(3, min(5, octave)))
                else:
                    pitch_el = ET.SubElement(note_el, "pitch")
                    ET.SubElement(pitch_el, "step").text = step
                    if alter:
                        ET.SubElement(pitch_el, "alter").text = str(alter)
                    ET.SubElement(pitch_el, "octave").text = str(octave)

                ET.SubElement(note_el, "duration").text = str(dur_div)
                if dur_div >= DIVISIONS * 4:
                    ntype = "whole"
                elif dur_div >= DIVISIONS * 2:
                    ntype = "half"
                elif dur_div >= DIVISIONS:
                    ntype = "quarter"
                elif dur_div >= DIVISIONS // 2:
                    ntype = "eighth"
                else:
                    ntype = "16th"
                ET.SubElement(note_el, "type").text = ntype
                if not is_chord:
                    cursor_div = max(cursor_div, onset_div + dur_div)
                    last_onset_div = onset_div

            if cursor_div < bar_div:
                rest_el = ET.SubElement(measure, "note")
                ET.SubElement(rest_el, "rest")
                ET.SubElement(rest_el, "duration").text = str(bar_div - cursor_div)

    xml_bytes = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    return xml_bytes


def notes_to_sheet_pdf_bytes(
    notes: list[dict[str, Any]],
    *,
    title: str = "MuScriptor Composition",
    composer: str = "MuScriptor Studio Pro",
    bpm: float = 120.0,
    beats_per_bar: int = 4,
    musical_key: str = "C major",
) -> bytes:
    """Engrave readable multi-staff Sheet Music PDF using ReportLab."""
    buf = io.BytesIO()
    c = pdf_canvas.Canvas(buf, pagesize=A4)
    width, height = A4
    margin_x = 46

    def draw_header(page_num: int):
        c.setFillColorRGB(0.08, 0.09, 0.12)
        c.setFont("Helvetica-Bold", 18 if page_num == 1 else 12)
        c.drawCentredString(width / 2, height - 48, title if page_num == 1 else f"{title} (p.{page_num})")
        if page_num == 1:
            c.setFont("Helvetica", 10)
            c.setFillColorRGB(0.32, 0.34, 0.4)
            c.drawString(margin_x, height - 70, f"Tempo: {bpm:.0f} BPM  |  Meter: {beats_per_bar}/4  |  Key: {musical_key}")
            c.drawRightString(width - margin_x, height - 70, f"Arranged by {composer}")
        c.setStrokeColorRGB(0.82, 0.84, 0.88)
        c.line(margin_x, height - 78, width - margin_x, height - 78)

    by_inst: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for n in notes:
        by_inst[n.get("instrument", "acoustic_piano")].append(n)
    if not by_inst:
        by_inst["acoustic_piano"] = []

    beat_sec = 60.0 / max(20.0, bpm)
    bar_beats = max(1, beats_per_bar)
    max_end_beats = max((float(n["end"]) / beat_sec for n in notes), default=bar_beats * 4)
    total_bars = max(1, math.ceil(max_end_beats / bar_beats))
    bars_per_system = 4

    # Diatonic step mapping relative to C4=28
    step_num = {"C": 0, "D": 1, "E": 2, "F": 3, "G": 4, "A": 5, "B": 6}

    def diatonic_pos(pitch: int, bass_clef: bool) -> int:
        step, _, octv = _pitch_to_step_alter_octave(pitch)
        abs_step = octv * 7 + step_num[step]
        # Bottom line of Treble = E4 (4*7+2 = 30), Bass = G2 (2*7+4 = 18)
        ref = 18 if bass_clef else 30
        return abs_step - ref

    page = 1
    draw_header(page)
    y = height - 120
    staff_line_gap = 5.5
    system_width = width - 2 * margin_x

    for inst, inst_notes in by_inst.items():
        label = INSTRUMENT_LABELS.get(inst, inst)
        bass_clef = "bass" in inst or inst in ("cello", "contrabass", "tuba", "trombone")
        inst_notes_sorted = sorted(inst_notes, key=lambda x: (x["start"], x["pitch"]))

        for sys_start_bar in range(0, total_bars, bars_per_system):
            if y < 110:
                c.showPage()
                page += 1
                draw_header(page)
                y = height - 115

            c.setFillColorRGB(0.12, 0.14, 0.18)
            c.setFont("Helvetica-Bold", 9.5)
            c.drawString(margin_x, y + 32, f"{label}  (m.{sys_start_bar + 1}–{min(total_bars, sys_start_bar + bars_per_system)})")

            # Draw 5 staff lines
            c.setStrokeColorRGB(0.25, 0.27, 0.32)
            c.setLineWidth(0.7)
            for li in range(5):
                ly = y + li * staff_line_gap
                c.line(margin_x, ly, width - margin_x, ly)

            # Clef & meter label
            c.setFont("Helvetica-Bold", 11)
            c.drawString(margin_x + 4, y + staff_line_gap * 1.4, "F:" if bass_clef else ("Perc" if inst == "drums" else "G"))
            c.setFont("Helvetica-Bold", 8.5)
            c.drawString(margin_x + 24, y + staff_line_gap * 2.5, str(bar_beats))
            c.drawString(margin_x + 24, y + staff_line_gap * 0.5, "4")

            content_x0 = margin_x + 40
            bar_w = (width - margin_x - content_x0) / bars_per_system

            for b_off in range(bars_per_system):
                bar_idx = sys_start_bar + b_off
                bx = content_x0 + b_off * bar_w
                if bar_idx >= total_bars:
                    break
                # Barline
                c.setStrokeColorRGB(0.2, 0.22, 0.28)
                c.setLineWidth(0.9)
                c.line(bx + bar_w, y, bx + bar_w, y + 4 * staff_line_gap)

                bar_start_b = bar_idx * bar_beats
                bar_end_b = (bar_idx + 1) * bar_beats
                b_notes = [
                    n for n in inst_notes_sorted if bar_start_b - 0.01 <= (float(n["start"]) / beat_sec) < bar_end_b - 0.01
                ]
                for n in b_notes:
                    rel_b = max(0.0, (float(n["start"]) / beat_sec) - bar_start_b)
                    nx = bx + 8 + (rel_b / bar_beats) * (bar_w - 14)
                    pitch = int(n["pitch"])
                    pos = diatonic_pos(pitch, bass_clef) if inst != "drums" else (pitch % 9)
                    pos = max(-4, min(12, pos))
                    ny = y + pos * (staff_line_gap / 2.0)

                    # Ledger line if outside staff
                    c.setStrokeColorRGB(0.3, 0.3, 0.35)
                    if pos < 0:
                        for lp in range(-2, pos - 1, -2):
                            ly = y + lp * (staff_line_gap / 2.0)
                            c.line(nx - 5, ly, nx + 5, ly)
                    elif pos > 8:
                        for lp in range(10, pos + 1, 2):
                            ly = y + lp * (staff_line_gap / 2.0)
                            c.line(nx - 5, ly, nx + 5, ly)

                    dur_b = (float(n["end"]) - float(n["start"])) / beat_sec
                    c.setFillColorRGB(0.08, 0.09, 0.12)
                    c.setStrokeColorRGB(0.08, 0.09, 0.12)
                    if dur_b >= 1.75:
                        c.circle(nx, ny, 2.7, stroke=1, fill=0)
                    else:
                        c.circle(nx, ny, 2.7, stroke=1, fill=1)
                    if dur_b < 3.5:
                        stem_dir = -1 if pos >= 4 else 1
                        sx = nx - 2.6 if stem_dir < 0 else nx + 2.6
                        c.line(sx, ny, sx, ny + stem_dir * 16)

            y -= 74

    c.save()
    return buf.getvalue()


def export_project_artifact(
    fmt: str,
    notes: list[dict[str, Any]],
    *,
    title: str = "MuScriptor Track",
    composer: str = "MuScriptor Studio Pro",
    bpm: float = 120.0,
    beats_per_bar: int = 4,
    musical_key: str = "C major",
    track_settings: dict[str, dict[str, Any]] | None = None,
    effects: dict[str, Any] | None = None,
) -> tuple[bytes, str]:
    """Export project into any supported format: mid, wav, mp3, flac, ogg, m4a, musicxml, pdf, json, jsonl, zip."""
    fmt_l = fmt.lower().lstrip(".")
    if fmt_l in ("mid", "midi"):
        return notes_to_midi_bytes(notes, bpm=bpm, beats_per_bar=beats_per_bar), "audio/midi"

    if fmt_l == "json":
        payload = {
            "title": title,
            "composer": composer,
            "bpm": bpm,
            "beats_per_bar": beats_per_bar,
            "musical_key": musical_key,
            "note_count": len(notes),
            "notes": notes,
        }
        return json.dumps(payload, indent=2, ensure_ascii=False).encode("utf-8"), "application/json"

    if fmt_l == "jsonl":
        lines = [json.dumps(n, ensure_ascii=False) for n in notes]
        return ("\n".join(lines) + "\n").encode("utf-8"), "application/x-ndjson"

    if fmt_l == "musicxml":
        return (
            notes_to_musicxml_bytes(
                notes, title=title, composer=composer, bpm=bpm, beats_per_bar=beats_per_bar
            ),
            "application/vnd.recordare.musicxml+xml",
        )

    if fmt_l == "pdf":
        return (
            notes_to_sheet_pdf_bytes(
                notes,
                title=title,
                composer=composer,
                bpm=bpm,
                beats_per_bar=beats_per_bar,
                musical_key=musical_key,
            ),
            "application/pdf",
        )

    if fmt_l in ("wav", "mp3", "flac", "ogg", "m4a"):
        stereo = synthesize_notes_to_stereo(notes, sr=SAMPLE_RATE, track_settings=track_settings)
        mastered = apply_mastering_chain(stereo, sr=SAMPLE_RATE, effects=effects)
        wav_bytes = encode_wav_bytes(mastered, SAMPLE_RATE)
        return _encode_audio_via_ffmpeg(wav_bytes, fmt_l, title=title, artist=composer)

    if fmt_l == "zip":
        by_inst: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for n in notes:
            by_inst[n.get("instrument", "acoustic_piano")].append(n)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            # Full mix WAV + MIDI + MusicXML + PDF
            zf.writestr("full_mix.mid", notes_to_midi_bytes(notes, bpm=bpm, beats_per_bar=beats_per_bar))
            zf.writestr(
                "full_score.musicxml",
                notes_to_musicxml_bytes(notes, title=title, composer=composer, bpm=bpm, beats_per_bar=beats_per_bar),
            )
            zf.writestr(
                "full_score.pdf",
                notes_to_sheet_pdf_bytes(notes, title=title, composer=composer, bpm=bpm, beats_per_bar=beats_per_bar, musical_key=musical_key),
            )
            stereo = apply_mastering_chain(
                synthesize_notes_to_stereo(notes, sr=SAMPLE_RATE, track_settings=track_settings),
                sr=SAMPLE_RATE,
                effects=effects,
            )
            zf.writestr("full_mix.wav", encode_wav_bytes(stereo, SAMPLE_RATE))

            for idx, (inst, inst_notes) in enumerate(by_inst.items(), start=1):
                stem_pcm = apply_mastering_chain(
                    synthesize_notes_to_stereo(inst_notes, sr=SAMPLE_RATE),
                    sr=SAMPLE_RATE,
                    effects={"normalize": False},
                )
                zf.writestr(f"stems/{idx:02d}_{inst}.wav", encode_wav_bytes(stem_pcm, SAMPLE_RATE))
                zf.writestr(
                    f"midi/{idx:02d}_{inst}.mid",
                    notes_to_midi_bytes(inst_notes, bpm=bpm, beats_per_bar=beats_per_bar),
                )
        return buf.getvalue(), "application/zip"

    raise ValueError(f"Định dạng xuất '{fmt}' chưa được hỗ trợ.")

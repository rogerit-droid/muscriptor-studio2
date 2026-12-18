import { useEffect, useRef, useState } from "react";
import type { StudioAudioEngine } from "../audioEngine";
import { colorForInstrument } from "../audioEngine";
import type { RollNote } from "../types";

export type RollTool = "select" | "pencil" | "eraser" | "scrub";

const KEY_W = 54;
const RULER_H = 26;
const MIN_PITCH = 28;
const MAX_PITCH = 96;
const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const IS_BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];

function pitchLabel(p: number) {
  return `${NOTE_NAMES[p % 12]}${Math.floor(p / 12) - 1}`;
}

export function PianoRollEditor(props: {
  notes: RollNote[];
  onChangeNotes: (notes: RollNote[]) => void;
  activeInstrument: string;
  allInstruments: string[];
  bpm: number;
  beatsPerBar: number;
  durationSec: number;
  playheadSec: number;
  onSeek: (sec: number) => void;
  tool: RollTool;
  snapStepsPerBeat: number;
  audio: StudioAudioEngine;
}) {
  const {
    notes,
    onChangeNotes,
    activeInstrument,
    allInstruments,
    bpm,
    beatsPerBar,
    durationSec,
    playheadSec,
    onSeek,
    tool,
    snapStepsPerBeat,
    audio,
  } = props;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pxPerSec, setPxPerSec] = useState(96);
  const [rowHeight, setRowHeight] = useState(14);
  const [scrollX, setScrollX] = useState(0);
  const [scrollY, setScrollY] = useState(260);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const dragRef = useRef<{
    mode: "draw" | "move" | "resize" | "scrub";
    noteId?: string;
    startPitch: number;
    startSec: number;
    origNote?: RollNote;
  } | null>(null);

  const totalRows = MAX_PITCH - MIN_PITCH + 1;
  const beatSec = 60 / Math.max(20, bpm);
  const snapSec = beatSec / Math.max(1, snapStepsPerBeat);

  const quantizeVal = (t: number) => Math.max(0, Math.round(t / snapSec) * snapSec);

  const coordsToMusic = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const sec = Math.max(0, (x - KEY_W + scrollX) / pxPerSec);
    const row = Math.floor((y - RULER_H + scrollY) / rowHeight);
    const pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, MAX_PITCH - row));
    return { x, y, sec, pitch };
  };

  const hitTestNote = (sec: number, pitch: number): { note: RollNote; edge: boolean } | null => {
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i];
      if (n.pitch === pitch && sec >= n.start && sec <= n.end) {
        const edge = n.end - sec <= Math.max(0.06, 10 / pxPerSec);
        return { note: n, edge };
      }
    }
    return null;
  };

  // Draw canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background
    ctx.fillStyle = "#0e1016";
    ctx.fillRect(0, 0, w, h);

    const gridRight = w;
    const gridBottom = h;

    ctx.save();
    ctx.beginPath();
    ctx.rect(KEY_W, RULER_H, gridRight - KEY_W, gridBottom - RULER_H);
    ctx.clip();

    // Pitch rows
    const firstRow = Math.max(0, Math.floor(scrollY / rowHeight));
    const lastRow = Math.min(totalRows - 1, Math.ceil((scrollY + h - RULER_H) / rowHeight));
    for (let r = firstRow; r <= lastRow; r++) {
      const pitch = MAX_PITCH - r;
      const y = RULER_H + r * rowHeight - scrollY;
      const isC = pitch % 12 === 0;
      const isBlack = IS_BLACK[pitch % 12];
      ctx.fillStyle = isC ? "#191c26" : isBlack ? "#11131a" : "#14161f";
      ctx.fillRect(KEY_W, y, w - KEY_W, rowHeight);
      ctx.strokeStyle = isC ? "rgba(255,255,255,0.10)" : "rgba(255,255,255,0.04)";
      ctx.beginPath();
      ctx.moveTo(KEY_W, y + rowHeight);
      ctx.lineTo(w, y + rowHeight);
      ctx.stroke();
    }

    // Time grid (bars & beats & subdivisions)
    const minSec = Math.max(0, scrollX / pxPerSec);
    const maxSec = (scrollX + (w - KEY_W)) / pxPerSec;
    const firstStep = Math.floor(minSec / snapSec);
    const lastStep = Math.ceil(maxSec / snapSec);
    for (let s = firstStep; s <= lastStep; s++) {
      const t = s * snapSec;
      const x = KEY_W + t * pxPerSec - scrollX;
      const isBeat = s % snapStepsPerBeat === 0;
      const beatIdx = Math.round(s / snapStepsPerBeat);
      const isBar = isBeat && beatIdx % beatsPerBar === 0;
      ctx.strokeStyle = isBar
        ? "rgba(255, 255, 255, 0.22)"
        : isBeat
          ? "rgba(255, 255, 255, 0.09)"
          : "rgba(255, 255, 255, 0.03)";
      ctx.lineWidth = isBar ? 1.2 : 1;
      ctx.beginPath();
      ctx.moveTo(x, RULER_H);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    // Notes
    for (const n of notes) {
      if (n.pitch < MIN_PITCH || n.pitch > MAX_PITCH) continue;
      if (n.end < minSec || n.start > maxSec) continue;
      const x = KEY_W + n.start * pxPerSec - scrollX;
      const nw = Math.max(6, (n.end - n.start) * pxPerSec - 1.5);
      const row = MAX_PITCH - n.pitch;
      const y = RULER_H + row * rowHeight - scrollY + 1;
      const nh = Math.max(4, rowHeight - 2);
      const color = colorForInstrument(n.instrument, allInstruments);
      const isSel = n.id === selectedId;
      const isActiveInst = n.instrument === activeInstrument;

      ctx.globalAlpha = isActiveInst ? 0.95 : 0.58;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(x, y, nw, nh, 3);
      ctx.fill();
      ctx.globalAlpha = 1;

      if (isSel) {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x, y, nw, nh);
      }
    }

    // Playhead line
    const phX = KEY_W + playheadSec * pxPerSec - scrollX;
    if (phX >= KEY_W && phX <= w) {
      ctx.strokeStyle = "#ff5b7a";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(phX, RULER_H);
      ctx.lineTo(phX, h);
      ctx.stroke();
    }
    ctx.restore();

    // Top Ruler
    ctx.fillStyle = "#14161f";
    ctx.fillRect(KEY_W, 0, w - KEY_W, RULER_H);
    ctx.strokeStyle = "rgba(255,255,255,0.1)";
    ctx.beginPath();
    ctx.moveTo(KEY_W, RULER_H);
    ctx.lineTo(w, RULER_H);
    ctx.stroke();

    const barSec = beatSec * beatsPerBar;
    const firstBar = Math.floor(minSec / barSec);
    const lastBar = Math.ceil(maxSec / barSec);
    ctx.fillStyle = "#aaacb9";
    ctx.font = "11px JetBrains Mono, monospace";
    for (let b = firstBar; b <= lastBar; b++) {
      const bx = KEY_W + b * barSec * pxPerSec - scrollX;
      if (bx < KEY_W - 20) continue;
      ctx.fillText(`M${b + 1}`, bx + 4, 17);
    }

    // Playhead triangle
    if (phX >= KEY_W && phX <= w) {
      ctx.fillStyle = "#ff5b7a";
      ctx.beginPath();
      ctx.moveTo(phX - 6, 4);
      ctx.lineTo(phX + 6, 4);
      ctx.lineTo(phX, RULER_H - 2);
      ctx.closePath();
      ctx.fill();
    }

    // Left Piano Keys
    ctx.fillStyle = "#121319";
    ctx.fillRect(0, RULER_H, KEY_W, h - RULER_H);
    for (let r = firstRow; r <= lastRow; r++) {
      const pitch = MAX_PITCH - r;
      const y = RULER_H + r * rowHeight - scrollY;
      if (y + rowHeight < RULER_H) continue;
      const isBlack = IS_BLACK[pitch % 12];
      ctx.fillStyle = isBlack ? "#1e202b" : "#d8dbe6";
      ctx.fillRect(1, y + 0.5, isBlack ? KEY_W * 0.65 : KEY_W - 3, rowHeight - 1);
      if (pitch % 12 === 0 || rowHeight >= 15) {
        ctx.fillStyle = isBlack ? "#9aa0b4" : "#222430";
        ctx.font = "9px JetBrains Mono, monospace";
        ctx.fillText(pitchLabel(pitch), 4, y + rowHeight - 3);
      }
    }
    ctx.fillStyle = "#181922";
    ctx.fillRect(0, 0, KEY_W, RULER_H);
    ctx.fillStyle = "#ff5b7a";
    ctx.font = "bold 10px Hanken Grotesk, sans-serif";
    ctx.fillText("KEYS", 12, 17);
  }, [notes, pxPerSec, rowHeight, scrollX, scrollY, playheadSec, selectedId, activeInstrument, allInstruments, bpm, beatsPerBar, snapStepsPerBeat]);

  const onMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y, sec, pitch } = coordsToMusic(e.clientX, e.clientY);

    // Click piano keys to audition note
    if (x < KEY_W && y > RULER_H) {
      audio.playNotePreview(activeInstrument, pitch, 0.35, 100);
      return;
    }

    // Click ruler to seek playhead
    if (y <= RULER_H && x >= KEY_W) {
      dragRef.current = { mode: "scrub", startPitch: pitch, startSec: sec };
      onSeek(sec);
      return;
    }

    if (tool === "scrub") {
      dragRef.current = { mode: "scrub", startPitch: pitch, startSec: sec };
      onSeek(sec);
      return;
    }

    const hit = hitTestNote(sec, pitch);

    if (tool === "eraser" || e.button === 2) {
      if (hit) {
        onChangeNotes(notes.filter((n) => n.id !== hit.note.id));
        if (selectedId === hit.note.id) setSelectedId(null);
      }
      return;
    }

    if (hit) {
      setSelectedId(hit.note.id);
      audio.playNotePreview(hit.note.instrument, hit.note.pitch, 0.25, hit.note.velocity);
      dragRef.current = {
        mode: hit.edge ? "resize" : "move",
        noteId: hit.note.id,
        startPitch: pitch,
        startSec: sec,
        origNote: { ...hit.note },
      };
      return;
    }

    if (tool === "pencil") {
      const qStart = quantizeVal(sec);
      const newNote: RollNote = {
        id: `n_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        pitch,
        start: Number(qStart.toFixed(4)),
        end: Number((qStart + snapSec).toFixed(4)),
        instrument: activeInstrument,
        velocity: 98,
      };
      setSelectedId(newNote.id);
      audio.playNotePreview(activeInstrument, pitch, 0.25, 98);
      onChangeNotes([...notes, newNote]);
      dragRef.current = {
        mode: "draw",
        noteId: newNote.id,
        startPitch: pitch,
        startSec: qStart,
        origNote: newNote,
      };
    } else {
      setSelectedId(null);
    }
  };

  const onMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const { sec, pitch } = coordsToMusic(e.clientX, e.clientY);

    if (drag.mode === "scrub") {
      onSeek(sec);
      return;
    }

    if (!drag.noteId || !drag.origNote) return;

    if (drag.mode === "draw" || drag.mode === "resize") {
      const baseStart = drag.origNote.start;
      const newEnd = Math.max(baseStart + snapSec * 0.5, quantizeVal(sec));
      onChangeNotes(
        notes.map((n) => (n.id === drag.noteId ? { ...n, end: Number(newEnd.toFixed(4)) } : n)),
      );
    } else if (drag.mode === "move") {
      const dt = sec - drag.startSec;
      const dp = pitch - drag.startPitch;
      const dur = drag.origNote.end - drag.origNote.start;
      const newStart = quantizeVal(Math.max(0, drag.origNote.start + dt));
      const newPitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, drag.origNote.pitch + dp));
      onChangeNotes(
        notes.map((n) =>
          n.id === drag.noteId
            ? {
                ...n,
                start: Number(newStart.toFixed(4)),
                end: Number((newStart + dur).toFixed(4)),
                pitch: newPitch,
              }
            : n,
        ),
      );
    }
  };

  const onMouseUp = () => {
    dragRef.current = null;
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setPxPerSec((p) => Math.max(24, Math.min(320, p * (e.deltaY < 0 ? 1.15 : 0.87))));
    } else if (e.altKey) {
      e.preventDefault();
      setRowHeight((r) => Math.max(8, Math.min(28, r + (e.deltaY < 0 ? 1 : -1))));
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const d = e.deltaX !== 0 ? e.deltaX : e.deltaY;
      setScrollX((sx) => Math.max(0, Math.min(durationSec * pxPerSec + 400, sx + d)));
    } else {
      setScrollY((sy) =>
        Math.max(0, Math.min(totalRows * rowHeight - 240, sy + e.deltaY * 0.6)),
      );
    }
  };

  return (
    <div className="relative flex flex-col w-full h-full select-none">
      <canvas
        ref={canvasRef}
        className="w-full h-[380px] rounded-xl border border-white/10 cursor-crosshair block"
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
        onContextMenu={(e) => e.preventDefault()}
        onWheel={onWheel}
      />
      <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#8e92a4] px-1">
        <span>
          Mẹo: Cuộn dọc = dịch cao độ • Shift+Cuộn = dịch thời gian • Ctrl+Cuộn = Zoom ngang • Chuột phải = Xóa nốt
        </span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="hover:text-white transition"
            onClick={() => setPxPerSec((p) => Math.max(30, p - 20))}
          >
            Zoom -
          </button>
          <span className="font-mono">{Math.round(pxPerSec)}px/s</span>
          <button
            type="button"
            className="hover:text-white transition"
            onClick={() => setPxPerSec((p) => Math.min(300, p + 20))}
          >
            Zoom +
          </button>
        </div>
      </div>
    </div>
  );
}

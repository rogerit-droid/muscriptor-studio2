import { useEffect, useRef, useState } from "react";
import type { StudioAudioEngine } from "../audioEngine";
import { Activity, Disc3, Keyboard } from "lucide-react";

const PIANO_KEYS = [
  { pitch: 60, label: "C4", key: "a", black: false },
  { pitch: 61, label: "C#4", key: "w", black: true },
  { pitch: 62, label: "D4", key: "s", black: false },
  { pitch: 63, label: "D#4", key: "e", black: true },
  { pitch: 64, label: "E4", key: "d", black: false },
  { pitch: 65, label: "F4", key: "f", black: false },
  { pitch: 66, label: "F#4", key: "t", black: true },
  { pitch: 67, label: "G4", key: "g", black: false },
  { pitch: 68, label: "G#4", key: "y", black: true },
  { pitch: 69, label: "A4", key: "h", black: false },
  { pitch: 70, label: "A#4", key: "u", black: true },
  { pitch: 71, label: "B4", key: "j", black: false },
  { pitch: 72, label: "C5", key: "k", black: false },
  { pitch: 73, label: "C#5", key: "o", black: true },
  { pitch: 74, label: "D5", key: "l", black: false },
  { pitch: 75, label: "D#5", key: "p", black: true },
  { pitch: 76, label: "E5", key: ";", black: false },
];

const DRUM_PADS = [
  { pitch: 36, name: "Kick", color: "#ff5b7a", hotkey: "1" },
  { pitch: 38, name: "Snare", color: "#ff8a5c", hotkey: "2" },
  { pitch: 42, name: "Closed HH", color: "#f5b942", hotkey: "3" },
  { pitch: 46, name: "Open HH", color: "#4ad295", hotkey: "4" },
  { pitch: 45, name: "Mid Tom", color: "#38bdf8", hotkey: "5" },
  { pitch: 49, name: "Crash", color: "#c084fc", hotkey: "6" },
];

export function VirtualKeyboardAndVisualizer(props: {
  audio: StudioAudioEngine;
  activeInstrument: string;
  isRecordingMidi: boolean;
  onToggleRecordMidi: () => void;
  onTriggerNote: (instrument: string, pitch: number) => void;
}) {
  const { audio, activeInstrument, isRecordingMidi, onToggleRecordMidi, onTriggerNote } = props;
  const specCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [activePitches, setActivePitches] = useState<Set<number>>(new Set());
  const [octaveOffset, setOctaveOffset] = useState(0);

  // Real-time Spectrum + Waveform Visualizer loop
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const canvas = specCanvasRef.current;
      const analyser = audio.getAnalyser();
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;
          ctx.fillStyle = "#0b0c10";
          ctx.fillRect(0, 0, w, h);

          if (analyser) {
            const bins = new Uint8Array(analyser.frequencyBinCount);
            analyser.getByteFrequencyData(bins);
            const count = 48;
            const barW = w / count;
            for (let i = 0; i < count; i++) {
              const v = bins[i] / 255;
              const bh = Math.max(2, v * (h - 8));
              const grad = ctx.createLinearGradient(0, h, 0, h - bh);
              grad.addColorStop(0, "#4ad295");
              grad.addColorStop(0.6, "#ff8a5c");
              grad.addColorStop(1, "#ff5b7a");
              ctx.fillStyle = grad;
              ctx.fillRect(i * barW + 1, h - bh, barW - 2, bh);
            }
          } else {
            ctx.strokeStyle = "rgba(255,255,255,0.12)";
            ctx.beginPath();
            ctx.moveTo(0, h / 2);
            ctx.lineTo(w, h / 2);
            ctx.stroke();
          }
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [audio]);

  const fire = (inst: string, pitch: number) => {
    audio.playNotePreview(inst, pitch, 0.3, 102);
    onTriggerNote(inst, pitch);
    setActivePitches((prev) => new Set(prev).add(pitch));
    setTimeout(() => {
      setActivePitches((prev) => {
        const n = new Set(prev);
        n.delete(pitch);
        return n;
      });
    }, 150);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const k = e.key.toLowerCase();
      const pk = PIANO_KEYS.find((x) => x.key === k);
      if (pk) fire(activeInstrument === "drums" ? "acoustic_piano" : activeInstrument, pk.pitch + octaveOffset * 12);
      const dp = DRUM_PADS.find((x) => x.hotkey === k);
      if (dp) fire("drums", dp.pitch);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {/* Virtual Piano + Live MIDI Record */}
      <div className="lg:col-span-6 studio-card p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Keyboard className="w-4 h-4 text-[#ff5b7a]" />
            <span>Đàn Piano Ảo (Phím A–L)</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setOctaveOffset((o) => Math.max(-2, o - 1))}
              className="px-2 py-0.5 text-xs rounded bg-white/10 hover:bg-white/20"
            >
              Oct -
            </button>
            <span className="text-xs font-mono text-[#aaacb9]">Oct {4 + octaveOffset}</span>
            <button
              type="button"
              onClick={() => setOctaveOffset((o) => Math.min(2, o + 1))}
              className="px-2 py-0.5 text-xs rounded bg-white/10 hover:bg-white/20"
            >
              Oct +
            </button>
            <button
              type="button"
              onClick={onToggleRecordMidi}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                isRecordingMidi
                  ? "bg-[#ff5b7a] text-white animate-pulse"
                  : "bg-white/10 text-[#aaacb9] hover:text-white"
              }`}
            >
              {isRecordingMidi ? "● Đang ghi MIDI" : "○ Ghi vào Roll"}
            </button>
          </div>
        </div>
        <div className="flex gap-1 overflow-x-auto pb-1">
          {PIANO_KEYS.map((k) => {
            const p = k.pitch + octaveOffset * 12;
            const active = activePitches.has(p);
            return (
              <button
                key={k.pitch}
                type="button"
                onMouseDown={() =>
                  fire(activeInstrument === "drums" ? "acoustic_piano" : activeInstrument, p)
                }
                className={`flex-1 min-w-[26px] h-20 rounded-b-lg border flex flex-col justify-end items-center pb-1.5 text-[10px] font-mono transition ${
                  k.black
                    ? active
                      ? "bg-[#ff5b7a] border-[#ff5b7a] text-white"
                      : "bg-[#1a1c26] border-white/15 text-[#9aa0b4] hover:bg-[#252838]"
                    : active
                      ? "bg-[#ff5b7a] border-[#ff5b7a] text-white"
                      : "bg-[#e7e9f2] border-black/20 text-[#1c1e26] hover:bg-white"
                }`}
              >
                <span className="opacity-70">{k.key.toUpperCase()}</span>
                <span className="font-bold">{k.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Drum Machine Pad */}
      <div className="lg:col-span-3 studio-card p-4">
        <div className="flex items-center gap-2 text-sm font-semibold mb-3">
          <Disc3 className="w-4 h-4 text-[#4ad295]" />
          <span>Drum Pad (Phím 1–6)</span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {DRUM_PADS.map((pad) => {
            const active = activePitches.has(pad.pitch);
            return (
              <button
                key={pad.pitch}
                type="button"
                onMouseDown={() => fire("drums", pad.pitch)}
                style={{
                  borderColor: active ? pad.color : "rgba(255,255,255,0.12)",
                  background: active ? `${pad.color}33` : "#0b0c10",
                }}
                className="h-14 rounded-lg border flex flex-col items-center justify-center text-xs transition hover:border-white/30"
              >
                <span className="font-semibold text-white">{pad.name}</span>
                <span className="text-[10px] font-mono text-[#8e92a4]">[{pad.hotkey}]</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Real-time Spectrum Analyzer */}
      <div className="lg:col-span-3 studio-card p-4 flex flex-col">
        <div className="flex items-center gap-2 text-sm font-semibold mb-2">
          <Activity className="w-4 h-4 text-[#38bdf8]" />
          <span>Spectrum Analyzer (FFT)</span>
        </div>
        <canvas
          ref={specCanvasRef}
          width={320}
          height={96}
          className="w-full h-24 rounded-lg border border-white/10"
        />
      </div>
    </div>
  );
}

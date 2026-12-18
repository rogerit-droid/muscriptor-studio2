import { useEffect, useRef, useState } from "react";
import { apiFetch, estimateTokens, saveBlobToDisk } from "../api";
import type { StudioAudioEngine } from "../audioEngine";
import { tr, type LangCode } from "../i18n";
import type { WorkloadEstimate } from "../types";
import {
  ArrowDown,
  ArrowUp,
  Coins,
  Download,
  Film,
  Layers,
  Play,
  Plus,
  Square,
  Trash2,
  Video,
} from "lucide-react";

type VisualizerStyle = "spectrum" | "circular" | "particles";

interface VideoSegment {
  id: string;
  title: string;
  subtitle: string;
  durationSec: number;
  visualizer: VisualizerStyle;
  accentA: string;
  accentB: string;
  bgDark: string;
}

const DEFAULT_SEGMENTS: VideoSegment[] = [
  {
    id: "seg1",
    title: "INTRO — AURASONIC",
    subtitle: "Giai điệu mở đầu theo nhịp điệu",
    durationSec: 4,
    visualizer: "spectrum",
    accentA: "#ff5b7a",
    accentB: "#ff8a5c",
    bgDark: "#0b0d17",
  },
  {
    id: "seg2",
    title: "CHORUS — CAO TRÀO",
    subtitle: "Sóng tròn năng lượng đồng bộ BPM",
    durationSec: 5,
    visualizer: "circular",
    accentA: "#4ad295",
    accentB: "#38bdf8",
    bgDark: "#08141c",
  },
  {
    id: "seg3",
    title: "OUTRO — NEON PULSE",
    subtitle: "Hiệu ứng hạt Neon chuyển động",
    durationSec: 4,
    visualizer: "particles",
    accentA: "#c084fc",
    accentB: "#f472b6",
    bgDark: "#140b1f",
  },
];

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
}

export function VideoStudioPanel(props: {
  lang: LangCode;
  isAdminFree: boolean;
  audio: StudioAudioEngine;
  projectTitle: string;
  bpm: number;
  onBalanceUpdate: (balance: number) => void;
}) {
  const { lang, isAdminFree, audio, projectTitle, bpm, onBalanceUpdate } = props;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<Particle[]>([]);

  const [segments, setSegments] = useState<VideoSegment[]>(DEFAULT_SEGMENTS);
  const [selectedSegId, setSelectedSegId] = useState<string>(DEFAULT_SEGMENTS[0].id);
  const [exportFormat, setExportFormat] = useState<"webm" | "mp4">("webm");
  const [aspectRatio, setAspectRatio] = useState<"16:9" | "9:16">("16:9");

  const [previewing, setPreviewing] = useState(false);
  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [currentSegIndex, setCurrentSegIndex] = useState(0);
  const [mergedVideoUrl, setMergedVideoUrl] = useState<string | null>(null);
  const [mergedFilename, setMergedFilename] = useState<string>("aurasonic-video.webm");
  const [estimate, setEstimate] = useState<WorkloadEstimate | null>(null);
  const [error, setError] = useState<string | null>(null);

  const previewRunRef = useRef<{ active: boolean; startMs: number; recorder?: MediaRecorder }>({
    active: false,
    startMs: 0,
  });

  const totalDuration = segments.reduce((acc, s) => acc + Math.max(2, s.durationSec), 0);

  useEffect(() => {
    estimateTokens("video_render", {
      segments: segments.length,
      duration_s: totalDuration,
      format: exportFormat,
    })
      .then(setEstimate)
      .catch(() => {});
  }, [segments.length, totalDuration, exportFormat]);

  // Initialize particles once
  useEffect(() => {
    const pts: Particle[] = [];
    for (let i = 0; i < 64; i++) {
      pts.push({
        x: Math.random(),
        y: Math.random(),
        vx: (Math.random() - 0.5) * 0.004,
        vy: (Math.random() - 0.5) * 0.004,
        r: 2 + Math.random() * 4,
      });
    }
    particlesRef.current = pts;
  }, []);

  // Segment resolution helper for elapsed time t
  const resolveSegmentAt = (t: number): { seg: VideoSegment; index: number; localProgress: number } => {
    let acc = 0;
    for (let i = 0; i < segments.length; i++) {
      const d = Math.max(2, segments[i].durationSec);
      if (t <= acc + d || i === segments.length - 1) {
        return {
          seg: segments[i],
          index: i,
          localProgress: Math.min(1, Math.max(0, (t - acc) / d)),
        };
      }
      acc += d;
    }
    return { seg: segments[0], index: 0, localProgress: 0 };
  };

  // Continuous Canvas render loop (idle preview of selected segment OR active timeline)
  useEffect(() => {
    let raf = 0;
    const renderFrame = (nowMs: number) => {
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;

          let seg = segments.find((s) => s.id === selectedSegId) || segments[0];
          let tSec = (nowMs / 1000) % Math.max(1, seg.durationSec);
          if (previewRunRef.current.active) {
            tSec = (nowMs - previewRunRef.current.startMs) / 1000;
            const resolved = resolveSegmentAt(tSec);
            seg = resolved.seg;
            setCurrentSegIndex(resolved.index);
            setElapsedSec(tSec);
          }

          // Sample live FFT from Web Audio Analyser (or synthetic beat pulse if silent)
          const analyser = audio.getAnalyser();
          const bins = new Uint8Array(64);
          let energy = 0;
          if (analyser && audio.isPlaying) {
            analyser.getByteFrequencyData(bins);
            for (let i = 0; i < bins.length; i++) energy += bins[i];
            energy = energy / (bins.length * 255);
          } else {
            const beatPhase = ((tSec * Math.max(40, bpm)) / 60) % 1;
            const pulse = Math.exp(-beatPhase * 5);
            for (let i = 0; i < bins.length; i++) {
              bins[i] = Math.min(
                255,
                Math.floor((0.25 + 0.65 * pulse * Math.abs(Math.sin(i * 0.35 + tSec * 4))) * 220),
              );
            }
            energy = 0.25 + 0.65 * pulse;
          }

          // Background gradient + beat glow
          const bg = ctx.createRadialGradient(w / 2, h / 2, 20, w / 2, h / 2, Math.max(w, h) * 0.75);
          bg.addColorStop(0, `${seg.accentA}${Math.floor(20 + energy * 45).toString(16).padStart(2, "0")}`);
          bg.addColorStop(1, seg.bgDark);
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, w, h);

          // Visualizer Layer
          if (seg.visualizer === "spectrum") {
            const count = 44;
            const barW = (w * 0.82) / count;
            const startX = w * 0.09;
            const baseY = h * 0.76;
            const grad = ctx.createLinearGradient(0, baseY - h * 0.45, 0, baseY);
            grad.addColorStop(0, seg.accentA);
            grad.addColorStop(1, seg.accentB);
            ctx.fillStyle = grad;
            for (let i = 0; i < count; i++) {
              const v = bins[i % bins.length] / 255;
              const bh = Math.max(8, v * h * 0.42);
              const bx = startX + i * barW;
              ctx.beginPath();
              ctx.roundRect(bx + 2, baseY - bh, Math.max(3, barW - 4), bh, 4);
              ctx.fill();
            }
          } else if (seg.visualizer === "circular") {
            const cx = w / 2;
            const cy = h * 0.48;
            const baseR = Math.min(w, h) * 0.17 + energy * 18;
            ctx.strokeStyle = seg.accentA;
            ctx.lineWidth = 3;
            ctx.beginPath();
            const pts = 64;
            for (let i = 0; i <= pts; i++) {
              const ang = (i / pts) * Math.PI * 2 + tSec * 0.6;
              const amp = (bins[i % bins.length] / 255) * Math.min(w, h) * 0.14;
              const r = baseR + amp;
              const px = cx + Math.cos(ang) * r;
              const py = cy + Math.sin(ang) * r;
              if (i === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
            ctx.closePath();
            ctx.stroke();

            ctx.strokeStyle = seg.accentB;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(cx, cy, baseR * 0.8, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            // Neon Particles
            const pts = particlesRef.current;
            for (let i = 0; i < pts.length; i++) {
              const p = pts[i];
              const speedBoost = 1 + energy * 3.5;
              p.x = (p.x + p.vx * speedBoost + 1) % 1;
              p.y = (p.y + p.vy * speedBoost + 1) % 1;
              const px = p.x * w;
              const py = p.y * h;
              const rad = p.r * (1 + energy * 1.4);
              ctx.fillStyle = i % 2 === 0 ? seg.accentA : seg.accentB;
              ctx.beginPath();
              ctx.arc(px, py, rad, 0, Math.PI * 2);
              ctx.fill();
            }
            // Center waveform ribbon
            ctx.strokeStyle = "#ffffffaa";
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            for (let i = 0; i < 48; i++) {
              const x = (i / 47) * w;
              const y = h * 0.55 + Math.sin(i * 0.5 + tSec * 6) * (15 + energy * 75);
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.stroke();
          }

          // Kinetic Typography Overlay
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.font = `bold ${Math.round(h * 0.065)}px "Hanken Grotesk", sans-serif`;
          ctx.fillText(seg.title, w / 2, h * 0.22);

          ctx.fillStyle = "#d5d7e2";
          ctx.font = `${Math.round(h * 0.036)}px "Hanken Grotesk", sans-serif`;
          ctx.fillText(seg.subtitle, w / 2, h * 0.87);

          // Watermark & BPM badge
          ctx.textAlign = "left";
          ctx.fillStyle = "rgba(255,255,255,0.65)";
          ctx.font = `bold ${Math.round(h * 0.028)}px "JetBrains Mono", monospace`;
          ctx.fillText(`AuraSonic Studio AI • ${bpm} BPM`, 18, h - 18);
        }
      }
      raf = requestAnimationFrame(renderFrame);
    };
    raf = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(raf);
  }, [segments, selectedSegId, audio, bpm]);

  function stopVideoRun() {
    if (previewRunRef.current.recorder && previewRunRef.current.recorder.state !== "inactive") {
      previewRunRef.current.recorder.stop();
    }
    previewRunRef.current.active = false;
    audio.stop();
    setPreviewing(false);
    setRecording(false);
  }

  function startMergedPreview() {
    if (previewing || recording) {
      stopVideoRun();
      return;
    }
    setError(null);
    audio.stop();
    audio.play();
    previewRunRef.current = { active: true, startMs: performance.now() };
    setPreviewing(true);

    window.setTimeout(() => {
      if (previewRunRef.current.active && !recording) {
        stopVideoRun();
      }
    }, totalDuration * 1000);
  }

  async function startMergeAndExport() {
    if (recording) {
      stopVideoRun();
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas || typeof MediaRecorder === "undefined") {
      setError("Trình duyệt không hỗ trợ MediaRecorder API.");
      return;
    }

    setError(null);
    setRecording(true);
    setPreviewing(false);

    try {
      // 1. Charge tokens + get collision-free Slug+Base36 filename
      const chargeRes = await apiFetch<{
        filename: string;
        token_charge: { balance_after: number };
      }>("/api/v1/video/charge", {
        method: "POST",
        body: JSON.stringify({
          title: projectTitle || "AuraSonic Visualizer",
          segments: segments.length,
          duration_s: totalDuration,
          format: exportFormat,
        }),
      });
      onBalanceUpdate(chargeRes.token_charge.balance_after);
      setMergedFilename(chargeRes.filename);

      // 2. Capture Canvas + Live Web Audio into unified MediaStream
      const canvasStream = canvas.captureStream(30);
      const audioStream = audio.getMediaStream();
      const combined = new MediaStream([
        ...canvasStream.getVideoTracks(),
        ...audioStream.getAudioTracks(),
      ]);

      const preferredMime =
        exportFormat === "mp4" && MediaRecorder.isTypeSupported("video/mp4")
          ? "video/mp4"
          : MediaRecorder.isTypeSupported("video/webm;codecs=vp9,opus")
            ? "video/webm;codecs=vp9,opus"
            : "video/webm";

      const chunks: BlobPart[] = [];
      const recorder = new MediaRecorder(combined, { mimeType: preferredMime });
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: preferredMime });
        if (mergedVideoUrl) URL.revokeObjectURL(mergedVideoUrl);
        const url = URL.createObjectURL(blob);
        setMergedVideoUrl(url);
        const finalName =
          preferredMime.includes("mp4")
            ? chargeRes.filename
            : chargeRes.filename.replace(/\.mp4$/i, ".webm");
        setMergedFilename(finalName);
        saveBlobToDisk(blob, finalName);
        setRecording(false);
        previewRunRef.current.active = false;
        audio.stop();
      };

      audio.stop();
      audio.play();
      previewRunRef.current = { active: true, startMs: performance.now(), recorder };
      recorder.start(250);

      // Auto-stop right after all merged segments complete
      window.setTimeout(() => {
        if (recorder.state !== "inactive") {
          recorder.stop();
        }
      }, totalDuration * 1000);
    } catch (e) {
      setError((e as Error).message);
      setRecording(false);
      previewRunRef.current.active = false;
      audio.stop();
    }
  }

  const activeSeg = segments.find((s) => s.id === selectedSegId) || segments[0];

  const updateSeg = (id: string, patch: Partial<VideoSegment>) => {
    setSegments((list) => list.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const addSegment = () => {
    const id = `seg_${Date.now()}`;
    const next: VideoSegment = {
      id,
      title: `SECTION ${segments.length + 1}`,
      subtitle: "Hiệu ứng sóng nhạc đồng bộ BPM",
      durationSec: 4,
      visualizer: segments.length % 3 === 0 ? "spectrum" : segments.length % 3 === 1 ? "circular" : "particles",
      accentA: "#38bdf8",
      accentB: "#4ad295",
      bgDark: "#0b0c10",
    };
    setSegments((list) => [...list, next]);
    setSelectedSegId(id);
  };

  const moveSeg = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= segments.length) return;
    const copy = [...segments];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    setSegments(copy);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left: Segment Timeline & Auto-Merger Controls */}
      <div className="lg:col-span-5 studio-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Film className="w-5 h-5 text-[#ff5b7a]" />
            <h2 className="text-lg font-bold">{tr(lang, "videoTitle")}</h2>
          </div>
          <span className="text-xs font-mono text-[#4ad295]">
            {segments.length} clips • {totalDuration}s
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex gap-1 bg-[#0b0c10] p-1 rounded-lg border border-white/10">
            {(["16:9", "9:16"] as const).map((ar) => (
              <button
                key={ar}
                type="button"
                onClick={() => setAspectRatio(ar)}
                className={`px-2.5 py-1 rounded font-mono ${
                  aspectRatio === ar ? "bg-[#ff5b7a] text-white" : "text-[#aaacb9]"
                }`}
              >
                {ar}
              </button>
            ))}
          </div>
          <div className="flex gap-1 bg-[#0b0c10] p-1 rounded-lg border border-white/10">
            {(["webm", "mp4"] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => setExportFormat(fmt)}
                className={`px-2.5 py-1 rounded font-mono uppercase ${
                  exportFormat === fmt ? "bg-[#4ad295] text-[#0b0c10] font-bold" : "text-[#aaacb9]"
                }`}
              >
                .{fmt}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={addSegment}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-bold"
          >
            <Plus className="w-3.5 h-3.5" /> {tr(lang, "addSegment")}
          </button>
        </div>

        {/* Segment List */}
        <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
          {segments.map((seg, idx) => (
            <div
              key={seg.id}
              onClick={() => setSelectedSegId(seg.id)}
              className={`rounded-xl border p-2.5 flex items-center justify-between gap-2 cursor-pointer transition ${
                seg.id === activeSeg.id
                  ? "bg-[#ff5b7a]/15 border-[#ff5b7a]"
                  : "bg-[#0b0c10] border-white/10 hover:border-white/25"
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-bold text-white truncate">
                  #{idx + 1} {seg.title}
                </div>
                <div className="text-[10px] font-mono text-[#8e92a4]">
                  {seg.visualizer.toUpperCase()} • {seg.durationSec}s
                </div>
              </div>
              <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                <button type="button" onClick={() => moveSeg(idx, -1)} className="p-1 rounded hover:bg-white/10">
                  <ArrowUp className="w-3 h-3" />
                </button>
                <button type="button" onClick={() => moveSeg(idx, 1)} className="p-1 rounded hover:bg-white/10">
                  <ArrowDown className="w-3 h-3" />
                </button>
                {segments.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setSegments((list) => list.filter((x) => x.id !== seg.id))}
                    className="p-1 rounded hover:bg-[#ff5b7a]/20 text-[#ff8a9f]"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Active Segment Editor */}
        <div className="rounded-xl bg-[#0b0c10] border border-white/10 p-3.5 space-y-2.5 text-xs">
          <div className="font-bold text-[#aaacb9] flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-[#38bdf8]" /> Tùy chỉnh phân đoạn đang chọn
          </div>
          <input
            type="text"
            value={activeSeg.title}
            onChange={(e) => updateSeg(activeSeg.id, { title: e.target.value })}
            placeholder="Tiêu đề chính..."
            className="w-full rounded-lg bg-[#121319] border border-white/15 px-2.5 py-1.5"
          />
          <input
            type="text"
            value={activeSeg.subtitle}
            onChange={(e) => updateSeg(activeSeg.id, { subtitle: e.target.value })}
            placeholder="Lời bài hát / Phụ đề..."
            className="w-full rounded-lg bg-[#121319] border border-white/15 px-2.5 py-1.5"
          />
          <div className="grid grid-cols-3 gap-2">
            <select
              value={activeSeg.visualizer}
              onChange={(e) => updateSeg(activeSeg.id, { visualizer: e.target.value as VisualizerStyle })}
              className="rounded-lg bg-[#121319] border border-white/15 px-2 py-1.5"
            >
              <option value="spectrum">Spectrum Bars</option>
              <option value="circular">Circular Wave</option>
              <option value="particles">Neon Particles</option>
            </select>
            <label className="flex items-center gap-1.5 bg-[#121319] border border-white/15 rounded-lg px-2 py-1">
              <span>Giây:</span>
              <input
                type="number"
                min={2}
                max={30}
                value={activeSeg.durationSec}
                onChange={(e) => updateSeg(activeSeg.id, { durationSec: Math.max(2, Number(e.target.value)) })}
                className="w-full bg-transparent font-mono outline-none"
              />
            </label>
            <div className="flex items-center justify-around bg-[#121319] border border-white/15 rounded-lg px-2">
              <input type="color" value={activeSeg.accentA} onChange={(e) => updateSeg(activeSeg.id, { accentA: e.target.value })} className="w-6 h-5 bg-transparent cursor-pointer" />
              <input type="color" value={activeSeg.accentB} onChange={(e) => updateSeg(activeSeg.id, { accentB: e.target.value })} className="w-6 h-5 bg-transparent cursor-pointer" />
            </div>
          </div>
        </div>

        {error && <div className="p-3 rounded-lg bg-[#ff5b7a]/10 border border-[#ff5b7a]/40 text-xs text-[#ff9aac]">{error}</div>}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={recording}
            onClick={startMergedPreview}
            className="py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold flex items-center justify-center gap-1.5"
          >
            {previewing ? <Square className="w-3.5 h-3.5 text-[#ff5b7a]" /> : <Play className="w-3.5 h-3.5 text-[#4ad295]" />}
            {previewing ? tr(lang, "stopPreview") : tr(lang, "previewMerged")}
          </button>
          <button
            type="button"
            onClick={() => void startMergeAndExport()}
            className="py-2.5 rounded-xl bg-gradient-to-r from-[#ff5b7a] to-[#ff8a5c] text-white text-xs font-bold flex items-center justify-center gap-1.5"
          >
            {recording ? <Square className="w-3.5 h-3.5" /> : <Video className="w-3.5 h-3.5" />}
            {recording
              ? tr(lang, "recordingVideo")
              : isAdminFree
                ? "Gộp & Xuất Video (FREE)"
                : `Xuất Video (${estimate?.total_tokens ?? "..."}t)`}
          </button>
        </div>
      </div>

      {/* Right: Live Canvas Visualizer + Exported Video Player */}
      <div className="lg:col-span-7 studio-card p-5 space-y-4">
        <div className="flex items-center justify-between text-xs">
          <div className="font-bold flex items-center gap-2">
            <Coins className="w-4 h-4 text-[#f5b942]" />
            <span>Live Canvas Visualizer ({aspectRatio})</span>
          </div>
          {(previewing || recording) && (
            <span className="font-mono text-[#ff5b7a] animate-pulse">
              ● Đoạn #{currentSegIndex + 1}/{segments.length} • {elapsedSec.toFixed(1)}s / {totalDuration}s
            </span>
          )}
        </div>

        <div className="flex justify-center bg-[#0b0c10] rounded-2xl border border-white/10 p-3">
          <canvas
            ref={canvasRef}
            width={aspectRatio === "16:9" ? 854 : 420}
            height={aspectRatio === "16:9" ? 480 : 746}
            className={`rounded-xl border border-white/10 ${
              aspectRatio === "16:9" ? "w-full max-h-[420px] object-contain" : "h-[420px] w-auto"
            }`}
          />
        </div>

        {mergedVideoUrl && (
          <div className="rounded-xl bg-[#0b0c10] border border-[#4ad295]/40 p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-[#4ad295]">✓ Đã gộp xong: {mergedFilename}</span>
              <a
                href={mergedVideoUrl}
                download={mergedFilename}
                className="inline-flex items-center gap-1 text-[#4ad295] hover:underline font-bold"
              >
                <Download className="w-3.5 h-3.5" /> Tải lại Video
              </a>
            </div>
            <video controls src={mergedVideoUrl} className="w-full max-h-56 rounded-lg" />
          </div>
        )}
      </div>
    </div>
  );
}

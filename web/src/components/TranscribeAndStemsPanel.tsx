import { useEffect, useRef, useState } from "react";
import { apiFetch, estimateTokens, getStoredToken, saveBlobToDisk } from "../api";
import type { BeatGrid, CatalogData, RollNote, WorkloadEstimate } from "../types";
import { AudioWaveform, Coins, Download, Mic, Scissors, Sliders, Square, Upload } from "lucide-react";

export function TranscribeAndStemsPanel(props: {
  catalog: CatalogData;
  onTranscriptionDone: (payload: {
    notes: RollNote[];
    bpm: number;
    beatsPerBar: number;
    beatGrid: BeatGrid | null;
    filename: string;
    balanceAfter?: number;
  }) => void;
  onBalanceUpdate: (balance: number) => void;
}) {
  const { catalog, onTranscriptionDone, onBalanceUpdate } = props;

  const [file, setFile] = useState<File | null>(null);
  const [durationEst, setDurationEst] = useState(30);
  const [modelSize, setModelSize] = useState<"small" | "medium" | "large">("medium");
  const [condInsts, setCondInsts] = useState<string[]>([]);
  const [transEstimate, setTransEstimate] = useState<WorkloadEstimate | null>(null);
  const [stemEstimate, setStemEstimate] = useState<WorkloadEstimate | null>(null);

  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ completed: number; total: number; notes: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Mic recording
  const [recording, setRecording] = useState(false);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  // Stems result
  const [stems, setStems] = useState<Record<string, string> | null>(null);

  // Audio DSP processor state
  const [pitchSemi, setPitchSemi] = useState(0);
  const [tempoFactor, setTempoFactor] = useState(1.0);
  const [eqLow, setEqLow] = useState(0);
  const [eqHigh, setEqHigh] = useState(0);
  const [reverbMix, setReverbMix] = useState(0.15);
  const [processedWavUrl, setProcessedWavUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return;
    // Rough client audio duration probe
    const url = URL.createObjectURL(file);
    const audioEl = new Audio(url);
    audioEl.onloadedmetadata = () => {
      if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        setDurationEst(Math.ceil(audioEl.duration));
      }
      URL.revokeObjectURL(url);
    };
    audioEl.onerror = () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    estimateTokens("transcribe", {
      duration_s: durationEst,
      model_size: modelSize,
      instrument_count: condInsts.length,
    })
      .then(setTransEstimate)
      .catch(() => {});
    estimateTokens("stem_separate", { duration_s: durationEst, stems: 4 })
      .then(setStemEstimate)
      .catch(() => {});
  }, [durationEst, modelSize, condInsts.length]);

  async function loadDemoTrack() {
    const resp = await fetch("/headache_by_lost_deposit_10s.mp3");
    const blob = await resp.blob();
    const demo = new File([blob], "Lost_Deposit_Headache_Demo.mp3", { type: "audio/mpeg" });
    setFile(demo);
    setDurationEst(10);
  }

  async function toggleMicRecord() {
    if (recording && mediaRecRef.current) {
      mediaRecRef.current.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data); };
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        const recordedFile = new File([blob], `mic_recording_${Date.now()}.webm`, { type: "audio/webm" });
        setFile(recordedFile);
        stream.getTracks().forEach((t) => t.stop());
      };
      rec.start();
      mediaRecRef.current = rec;
      setRecording(true);
      setError(null);
    } catch {
      setError("Không thể truy cập Micro. Hãy cấp quyền Micro trong trình duyệt.");
    }
  }

  async function handleTranscribe() {
    if (!file) return;
    setBusy("transcribe");
    setError(null);
    setProgress({ completed: 0, total: 1, notes: 0 });
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("model_size", modelSize);
      for (const inst of condInsts) form.append("instruments", inst);

      const token = getStoredToken();
      const headers = new Headers();
      if (token) headers.set("Authorization", `Bearer ${token}`);

      const resp = await fetch("/api/transcribe", {
        method: "POST",
        headers,
        credentials: "include",
        body: form,
      });
      if (!resp.ok) {
        const text = await resp.text();
        let msg = text;
        try {
          const j = JSON.parse(text);
          msg = j.detail?.message || j.detail || text;
        } catch { /* ignore */ }
        throw new Error(msg);
      }

      const reader = resp.body!.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const openMap = new Map<number, { pitch: number; start: number; instrument: string; velocity: number }>();
      const collected: RollNote[] = [];

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const ev = JSON.parse(line.slice(6));
          if (ev.type === "progress") {
            setProgress((p) => ({
              completed: ev.completed,
              total: ev.total,
              notes: p?.notes ?? collected.length,
            }));
          } else if (ev.type === "start") {
            openMap.set(ev.index, {
              pitch: ev.pitch,
              start: ev.start_time,
              instrument: ev.instrument,
              velocity: ev.velocity ?? 92,
            });
          } else if (ev.type === "end") {
            const s = openMap.get(ev.start_event_index);
            if (s) {
              openMap.delete(ev.start_event_index);
              collected.push({
                id: `tr_${ev.start_event_index}_${collected.length}`,
                pitch: s.pitch,
                start: s.start,
                end: ev.end_time,
                instrument: s.instrument,
                velocity: s.velocity,
              });
              setProgress((p) => p ? { ...p, notes: collected.length } : null);
            }
          } else if (ev.type === "transcription_complete") {
            const grid: BeatGrid | null = ev.beat_grid ?? null;
            const bal = ev.token_charge?.balance_after;
            if (typeof bal === "number") onBalanceUpdate(bal);
            onTranscriptionDone({
              notes: collected,
              bpm: grid?.bpm ?? 120,
              beatsPerBar: grid?.beats_per_bar ?? 4,
              beatGrid: grid,
              filename: file.name.replace(/\.[^.]+$/, ""),
              balanceAfter: bal,
            });
          }
        }
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleStemSeparate() {
    if (!file) return;
    setBusy("stems");
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await apiFetch<{
        stems: Record<string, string>;
        token_charge: { balance_after: number };
      }>("/api/stems/separate", { method: "POST", body: form });
      setStems(res.stems);
      if (typeof res.token_charge?.balance_after === "number") {
        onBalanceUpdate(res.token_charge.balance_after);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleAudioDspProcess() {
    if (!file) return;
    setBusy("dsp");
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("pitch_semitones", String(pitchSemi));
      form.append("tempo_factor", String(tempoFactor));
      form.append("eq_low_db", String(eqLow));
      form.append("eq_high_db", String(eqHigh));
      form.append("reverb_mix", String(reverbMix));
      const res = await apiFetch<{
        audio_wav_b64: string;
        token_charge: { balance_after: number };
      }>("/api/audio/process", { method: "POST", body: form });
      const bin = Uint8Array.from(atob(res.audio_wav_b64), (c) => c.charCodeAt(0));
      const blob = new Blob([bin], { type: "audio/wav" });
      if (processedWavUrl) URL.revokeObjectURL(processedWavUrl);
      setProcessedWavUrl(URL.createObjectURL(blob));
      if (typeof res.token_charge?.balance_after === "number") {
        onBalanceUpdate(res.token_charge.balance_after);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const downloadBase64Wav = (b64: string, name: string) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    saveBlobToDisk(new Blob([bin], { type: "audio/wav" }), name);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left: Upload / Mic + Audio-to-MIDI Transcription */}
      <div className="lg:col-span-6 studio-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AudioWaveform className="w-5 h-5 text-[#ff5b7a]" />
            <h2 className="text-lg font-bold">Audio-to-MIDI AI Transcription</h2>
          </div>
          <button
            type="button"
            onClick={() => void loadDemoTrack()}
            className="text-xs px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[#d5d7e2]"
          >
            Dùng nhạc mẫu (10s)
          </button>
        </div>

        {/* Dropzone + Mic */}
        <div className="rounded-xl border border-dashed border-white/20 bg-[#0b0c10] p-5 text-center space-y-3">
          <input
            id="audio-upload-input"
            type="file"
            accept="audio/*,.mid,.midi,.mp3,.wav,.flac,.ogg,.m4a,.webm"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) { setFile(f); setStems(null); setProcessedWavUrl(null); }
            }}
          />
          <div className="flex flex-wrap justify-center gap-3">
            <label
              htmlFor="audio-upload-input"
              className="cursor-pointer inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#ff5b7a] text-white text-sm font-semibold hover:opacity-90"
            >
              <Upload className="w-4 h-4" />
              Chọn file Audio / MIDI
            </label>
            <button
              type="button"
              onClick={() => void toggleMicRecord()}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold border transition ${
                recording
                  ? "bg-red-500/20 border-red-400 text-red-300 animate-pulse"
                  : "bg-white/5 border-white/15 text-white hover:bg-white/10"
              }`}
            >
              {recording ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              {recording ? "Dừng ghi âm" : "Ghi âm từ Micro"}
            </button>
          </div>
          {file ? (
            <div className="text-xs font-mono text-[#4ad295]">
              Đã chọn: {file.name} ({(file.size / 1024).toFixed(1)} KB • ~{durationEst}s)
            </div>
          ) : (
            <div className="text-xs text-[#8e92a4]">Hỗ trợ MP3, WAV, FLAC, OGG, M4A, WEBM và MIDI</div>
          )}
        </div>

        {/* Model + Conditioning */}
        <div className="grid grid-cols-3 gap-2">
          {(["small", "medium", "large"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setModelSize(m)}
              className={`p-2.5 rounded-xl border text-left transition ${
                modelSize === m
                  ? "bg-[#ff5b7a]/15 border-[#ff5b7a] text-white"
                  : "bg-[#0b0c10] border-white/10 text-[#aaacb9]"
              }`}
            >
              <div className="text-xs font-bold uppercase">{m}</div>
              <div className="text-[10px] opacity-75">
                {m === "small" ? "Nhanh • Tiết kiệm token" : m === "medium" ? "Cân bằng chuẩn" : "Độ chính xác cao"}
              </div>
            </button>
          ))}
        </div>

        <div>
          <label className="block text-xs text-[#aaacb9] mb-1">
            Lọc nhạc cụ mục tiêu (Conditioning — tùy chọn):
          </label>
          <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-2 rounded-xl bg-[#0b0c10] border border-white/10">
            {catalog.instruments.slice(0, 18).map((inst) => {
              const on = condInsts.includes(inst);
              return (
                <button
                  key={inst}
                  type="button"
                  onClick={() =>
                    setCondInsts((prev) =>
                      prev.includes(inst) ? prev.filter((x) => x !== inst) : [...prev, inst],
                    )
                  }
                  className={`px-2 py-0.5 rounded text-[11px] ${
                    on ? "bg-[#ff5b7a] text-white" : "bg-white/5 text-[#aaacb9]"
                  }`}
                >
                  {catalog.instrument_labels[inst] ?? inst}
                </button>
              );
            })}
          </div>
        </div>

        {progress && busy === "transcribe" && (
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs font-mono text-[#aaacb9]">
              <span>Đang stream nốt nhạc... ({progress.notes} nốt)</span>
              <span>{Math.round((progress.completed / Math.max(1, progress.total)) * 100)}%</span>
            </div>
            <div className="h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-[#ff5b7a] to-[#4ad295] transition-all"
                style={{ width: `${Math.round((progress.completed / Math.max(1, progress.total)) * 100)}%` }}
              />
            </div>
          </div>
        )}

        <button
          type="button"
          disabled={!file || busy !== null}
          onClick={() => void handleTranscribe()}
          className="w-full py-3 rounded-xl bg-gradient-to-r from-[#ff5b7a] to-[#ff8a5c] text-white font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <Coins className="w-4 h-4" />
          {busy === "transcribe"
            ? "Đang nhận diện nốt nhạc..."
            : `Chuyển Audio sang MIDI (${transEstimate?.total_tokens ?? "..."} tokens)`}
        </button>

        {error && (
          <div className="p-3 rounded-lg bg-[#ff5b7a]/10 border border-[#ff5b7a]/40 text-xs text-[#ff9aac]">
            {error}
          </div>
        )}
      </div>

      {/* Right: 4-Stem Separator + DSP Audio Effects */}
      <div className="lg:col-span-6 space-y-5">
        {/* Stem Separator */}
        <div className="studio-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Scissors className="w-5 h-5 text-[#4ad295]" />
              <h3 className="text-base font-bold">Tách Stem 4 Kênh (Vocals / Drums / Bass / Other)</h3>
            </div>
            <span className="text-xs font-mono text-[#4ad295]">
              {stemEstimate?.total_tokens ?? "..."} tokens
            </span>
          </div>

          <button
            type="button"
            disabled={!file || busy !== null}
            onClick={() => void handleStemSeparate()}
            className="w-full py-2.5 rounded-xl bg-[#4ad295]/20 border border-[#4ad295]/40 text-[#4ad295] font-semibold text-sm hover:bg-[#4ad295]/30 disabled:opacity-50"
          >
            {busy === "stems" ? "Đang tách phổ HPSS..." : "Tách 4 Stems ngay"}
          </button>

          {stems && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
              {Object.entries(stems).map(([stemName, b64]) => (
                <div key={stemName} className="rounded-xl bg-[#0b0c10] border border-white/10 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase text-white">{stemName}</span>
                    <button
                      type="button"
                      onClick={() => downloadBase64Wav(b64, `${stemName}_stem.wav`)}
                      className="inline-flex items-center gap-1 text-[11px] text-[#4ad295] hover:underline"
                    >
                      <Download className="w-3 h-3" /> WAV
                    </button>
                  </div>
                  <audio controls src={`data:audio/wav;base64,${b64}`} className="w-full h-8" />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* DSP Audio Processor */}
        <div className="studio-card p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Sliders className="w-5 h-5 text-[#38bdf8]" />
            <h3 className="text-base font-bold">Xử lý Audio DSP (Pitch, Tempo, EQ, Reverb)</h3>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <label className="space-y-1">
              <div className="flex justify-between text-[#aaacb9]">
                <span>Pitch Shift</span>
                <span className="font-mono text-white">{pitchSemi > 0 ? `+${pitchSemi}` : pitchSemi} st</span>
              </div>
              <input type="range" min={-12} max={12} step={1} value={pitchSemi} onChange={(e) => setPitchSemi(Number(e.target.value))} className="w-full accent-[#38bdf8]" />
            </label>
            <label className="space-y-1">
              <div className="flex justify-between text-[#aaacb9]">
                <span>Tốc độ (Tempo)</span>
                <span className="font-mono text-white">{tempoFactor.toFixed(2)}x</span>
              </div>
              <input type="range" min={0.6} max={1.5} step={0.05} value={tempoFactor} onChange={(e) => setTempoFactor(Number(e.target.value))} className="w-full accent-[#38bdf8]" />
            </label>
            <label className="space-y-1">
              <div className="flex justify-between text-[#aaacb9]">
                <span>Reverb</span>
                <span className="font-mono text-white">{Math.round(reverbMix * 100)}%</span>
              </div>
              <input type="range" min={0} max={0.6} step={0.05} value={reverbMix} onChange={(e) => setReverbMix(Number(e.target.value))} className="w-full accent-[#38bdf8]" />
            </label>
            <label className="space-y-1">
              <div className="flex justify-between text-[#aaacb9]">
                <span>Bass EQ</span>
                <span className="font-mono text-white">{eqLow} dB</span>
              </div>
              <input type="range" min={-10} max={10} step={1} value={eqLow} onChange={(e) => setEqLow(Number(e.target.value))} className="w-full accent-[#38bdf8]" />
            </label>
            <label className="space-y-1">
              <div className="flex justify-between text-[#aaacb9]">
                <span>Treble EQ</span>
                <span className="font-mono text-white">{eqHigh} dB</span>
              </div>
              <input type="range" min={-10} max={10} step={1} value={eqHigh} onChange={(e) => setEqHigh(Number(e.target.value))} className="w-full accent-[#38bdf8]" />
            </label>
          </div>
          <button
            type="button"
            disabled={!file || busy !== null}
            onClick={() => void handleAudioDspProcess()}
            className="w-full py-2.5 rounded-xl bg-[#38bdf8]/20 border border-[#38bdf8]/40 text-[#38bdf8] font-semibold text-sm hover:bg-[#38bdf8]/30 disabled:opacity-50"
          >
            {busy === "dsp" ? "Đang xử lý DSP..." : "Render Audio đã xử lý DSP"}
          </button>
          {processedWavUrl && (
            <div className="pt-2 space-y-2">
              <audio controls src={processedWavUrl} className="w-full h-9" />
              <a
                href={processedWavUrl}
                download={`processed_${file?.name.replace(/\.[^.]+$/, "") || "audio"}.wav`}
                className="inline-flex items-center gap-1.5 text-xs text-[#38bdf8] hover:underline"
              >
                <Download className="w-3.5 h-3.5" /> Tải file WAV đã xử lý
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

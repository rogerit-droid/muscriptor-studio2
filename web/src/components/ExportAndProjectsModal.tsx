import { useEffect, useState } from "react";
import {
  deleteProject,
  duplicateProject,
  estimateTokens,
  exportFile,
  listProjects,
  loadProject,
  saveBlobToDisk,
} from "../api";
import type {
  EffectsConfig,
  ExportHistoryItem,
  ProjectFull,
  ProjectSummary,
  RollNote,
  SubscriptionPlan,
  TrackConfig,
  WorkloadEstimate,
} from "../types";
import { Copy, Download, FileAudio, FileCode2, FileText, FolderOpen, Trash2, Archive, Coins } from "lucide-react";

const FORMAT_CARDS = [
  { id: "midi", label: "MIDI (.mid)", desc: "Đa track DAW chuẩn", cat: "Ký hiệu" },
  { id: "wav", label: "WAV (.wav)", desc: "Lossless PCM 44.1kHz", cat: "Audio" },
  { id: "mp3", label: "MP3 (.mp3)", desc: "320kbps kèm ID3 Tag", cat: "Audio" },
  { id: "flac", label: "FLAC (.flac)", desc: "Lossless nén dung lượng", cat: "Audio" },
  { id: "ogg", label: "OGG (.ogg)", desc: "Vorbis chất lượng cao", cat: "Audio" },
  { id: "m4a", label: "M4A / AAC (.m4a)", desc: "Chuẩn Apple / Di động", cat: "Audio" },
  { id: "musicxml", label: "MusicXML (.musicxml)", desc: "Mở trong MuseScore / Finale", cat: "Bản nhạc" },
  { id: "pdf", label: "PDF Sheet (.pdf)", desc: "Khuông nhạc in ấn chuyên nghiệp", cat: "Bản nhạc" },
  { id: "json", label: "JSON (.json)", desc: "Dữ liệu nốt & hợp âm", cat: "Dữ liệu" },
  { id: "jsonl", label: "JSONL (.jsonl)", desc: "Streaming events line-by-line", cat: "Dữ liệu" },
  { id: "zip", label: "Stems Bundle (.zip)", desc: "Từng track WAV + MIDI + PDF + XML", cat: "Trọn bộ" },
];

export function ExportAndProjectsPanel(props: {
  currentProjectId: string | null;
  projectTitle: string;
  bpm: number;
  beatsPerBar: number;
  musicalKey: string;
  scaleType: string;
  notes: RollNote[];
  tracks: TrackConfig[];
  effects: EffectsConfig;
  plan: SubscriptionPlan;
  onLoadProject: (proj: ProjectFull) => void;
  onBalanceUpdate: (balance: number) => void;
}) {
  const {
    currentProjectId,
    projectTitle,
    bpm,
    beatsPerBar,
    musicalKey,
    scaleType,
    notes,
    tracks,
    effects,
    plan,
    onLoadProject,
    onBalanceUpdate,
  } = props;

  const [selectedFmt, setSelectedFmt] = useState("mp3");
  const [quantizeOnExport, setQuantizeOnExport] = useState(true);
  const [subdivision, setSubdivision] = useState(4);
  const [fillGaps, setFillGaps] = useState(0.25);
  const [estimate, setEstimate] = useState<WorkloadEstimate | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [exportsHistory, setExportsHistory] = useState<ExportHistoryItem[]>([]);

  const refreshLists = () => {
    listProjects()
      .then((res) => {
        setProjects(res.projects);
        setExportsHistory(res.exports);
      })
      .catch(() => {});
  };

  useEffect(() => {
    refreshLists();
  }, []);

  useEffect(() => {
    const duration_s = notes.reduce((m, n) => Math.max(m, n.end), 10);
    const tracks_count = Math.max(1, new Set(notes.map((n) => n.instrument)).size);
    estimateTokens("export", { format: selectedFmt, duration_s, tracks_count })
      .then(setEstimate)
      .catch(() => {});
  }, [selectedFmt, notes]);

  async function handleExport() {
    setExportBusy(true);
    setError(null);
    setExportMsg(null);
    try {
      const trackSettings: Record<string, TrackConfig> = {};
      for (const t of tracks) trackSettings[t.instrument] = t;

      const res = await exportFile({
        project_id: currentProjectId,
        title: projectTitle || "MuScriptor Track",
        format: selectedFmt,
        bpm,
        beats_per_bar: beatsPerBar,
        musical_key: musicalKey,
        scale_type: scaleType,
        notes,
        track_settings: trackSettings,
        effects,
        quantize: quantizeOnExport,
        subdivision,
        fill_gaps: fillGaps,
      });
      saveBlobToDisk(res.blob, res.filename);
      if (res.balanceAfter !== null) onBalanceUpdate(res.balanceAfter);
      setExportMsg(`Đã xuất file chống trùng: ${res.filename} (-${res.tokensCost} tokens)`);
      refreshLists();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setExportBusy(false);
    }
  }

  async function handleOpen(id: string) {
    const res = await loadProject(id);
    onLoadProject(res.project);
  }

  async function handleDuplicate(id: string) {
    await duplicateProject(id);
    refreshLists();
  }

  async function handleDelete(id: string) {
    if (!window.confirm("Xóa dự án này khỏi tài khoản?")) return;
    await deleteProject(id);
    refreshLists();
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Multi-Format Export Studio */}
      <div className="lg:col-span-6 studio-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Download className="w-5 h-5 text-[#ff5b7a]" />
            <h2 className="text-lg font-bold">Xuất đủ 11 định dạng File</h2>
          </div>
          {estimate && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#ff5b7a]/15 border border-[#ff5b7a]/30 text-xs font-mono text-[#ff9aac]">
              <Coins className="w-3.5 h-3.5" />
              {estimate.total_tokens} tokens
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {FORMAT_CARDS.map((f) => {
            const allowed = plan.allowed_formats.includes(f.id);
            const active = selectedFmt === f.id;
            return (
              <button
                key={f.id}
                type="button"
                disabled={!allowed}
                onClick={() => setSelectedFmt(f.id)}
                className={`p-2.5 rounded-xl border text-left transition ${
                  active
                    ? "bg-[#ff5b7a]/15 border-[#ff5b7a] text-white"
                    : allowed
                      ? "bg-[#0b0c10] border-white/10 text-[#d5d7e2] hover:border-white/25"
                      : "bg-[#0b0c10]/50 border-white/5 text-[#5a5c68] cursor-not-allowed"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold">{f.label}</span>
                  {f.cat === "Audio" ? (
                    <FileAudio className="w-3.5 h-3.5 opacity-60" />
                  ) : f.cat === "Trọn bộ" ? (
                    <Archive className="w-3.5 h-3.5 opacity-60" />
                  ) : f.cat === "Bản nhạc" ? (
                    <FileText className="w-3.5 h-3.5 opacity-60" />
                  ) : (
                    <FileCode2 className="w-3.5 h-3.5 opacity-60" />
                  )}
                </div>
                <div className="text-[10px] opacity-75 mt-0.5">
                  {allowed ? f.desc : "Yêu cầu gói Creator Pro"}
                </div>
              </button>
            );
          })}
        </div>

        <div className="rounded-xl bg-[#0b0c10] border border-white/10 p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={quantizeOnExport}
              onChange={(e) => setQuantizeOnExport(e.target.checked)}
              className="accent-[#ff5b7a]"
            />
            <span>Quantize khi xuất</span>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-[#aaacb9]">Grid:</span>
            <select
              value={subdivision}
              onChange={(e) => setSubdivision(Number(e.target.value))}
              className="bg-[#181922] border border-white/15 rounded px-2 py-1"
            >
              <option value={2}>1/8</option>
              <option value={3}>1/8T</option>
              <option value={4}>1/16</option>
              <option value={8}>1/32</option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-[#aaacb9]">Lấp rest:</span>
            <select
              value={fillGaps}
              onChange={(e) => setFillGaps(Number(e.target.value))}
              className="bg-[#181922] border border-white/15 rounded px-2 py-1"
            >
              <option value={0}>Không</option>
              <option value={0.25}>1/16 beat</option>
              <option value={0.5}>1/8 beat</option>
            </select>
          </label>
        </div>

        {error && <div className="p-3 rounded-lg bg-[#ff5b7a]/10 border border-[#ff5b7a]/40 text-xs text-[#ff9aac]">{error}</div>}
        {exportMsg && <div className="p-3 rounded-lg bg-[#4ad295]/10 border border-[#4ad295]/40 text-xs text-[#4ad295]">{exportMsg}</div>}

        <button
          type="button"
          disabled={exportBusy || notes.length === 0}
          onClick={() => void handleExport()}
          className="w-full py-3 rounded-xl bg-gradient-to-r from-[#ff5b7a] to-[#ff8a5c] text-white font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <Download className="w-4 h-4" />
          {exportBusy
            ? "Đang tổng hợp & đóng gói file..."
            : `Xuất ${selectedFmt.toUpperCase()} (${estimate?.total_tokens ?? "..."} tokens)`}
        </button>

        {exportsHistory.length > 0 && (
          <div className="pt-2">
            <div className="text-xs font-semibold text-[#aaacb9] mb-2">Lịch sử xuất gần đây (tên file tự động chống trùng):</div>
            <div className="max-h-36 overflow-y-auto space-y-1.5 text-xs">
              {exportsHistory.map((ex) => (
                <div key={ex.id} className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-[#0b0c10] border border-white/5">
                  <span className="font-mono text-[#d5d7e2] truncate max-w-[260px]">{ex.filename}</span>
                  <span className="text-[#8e92a4] font-mono">
                    {(ex.file_size / 1024).toFixed(1)} KB • -{ex.tokens_cost}t
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Saved Projects Library */}
      <div className="lg:col-span-6 studio-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FolderOpen className="w-5 h-5 text-[#4ad295]" />
            <h2 className="text-lg font-bold">Dự án đã lưu ({projects.length}/{plan.max_projects})</h2>
          </div>
          <button
            type="button"
            onClick={refreshLists}
            className="text-xs px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15"
          >
            Làm mới
          </button>
        </div>

        {projects.length === 0 ? (
          <div className="rounded-xl bg-[#0b0c10] border border-white/10 p-8 text-center text-sm text-[#8e92a4]">
            Chưa có dự án nào được lưu. Bấm <strong>Lưu dự án</strong> trên thanh công cụ DAW để lưu bài nhạc hiện tại!
          </div>
        ) : (
          <div className="space-y-2.5 max-h-[460px] overflow-y-auto pr-1">
            {projects.map((p) => (
              <div
                key={p.id}
                className={`rounded-xl border p-3.5 flex items-center justify-between gap-3 transition ${
                  p.id === currentProjectId
                    ? "bg-[#4ad295]/10 border-[#4ad295]/40"
                    : "bg-[#0b0c10] border-white/10 hover:border-white/20"
                }`}
              >
                <div className="min-w-0">
                  <div className="font-semibold text-sm text-white truncate">{p.name}</div>
                  <div className="text-[11px] text-[#8e92a4] font-mono mt-0.5">
                    {p.bpm} BPM • {p.musical_key} {p.scale_type} • {p.note_count} nốt • {p.track_count} tracks
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleOpen(p.id)}
                    className="px-2.5 py-1.5 rounded-lg bg-[#4ad295] text-[#0b0c10] text-xs font-bold hover:opacity-90"
                  >
                    Mở
                  </button>
                  <button
                    type="button"
                    title="Nhân bản (tự đặt tên không trùng)"
                    onClick={() => void handleDuplicate(p.id)}
                    className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-[#d5d7e2]"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Xóa dự án"
                    onClick={() => void handleDelete(p.id)}
                    className="p-1.5 rounded-lg bg-white/5 hover:bg-[#ff5b7a]/20 text-[#ff8a9f]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

import { useEffect, useState } from "react";
import { aiCompose, aiCopilot, estimateTokens } from "../api";
import type { CatalogData, ProjectFull, RollNote, WorkloadEstimate } from "../types";
import { Bot, Sparkles, Wand2, Coins, Sliders } from "lucide-react";

const GENRE_CARDS = [
  { id: "lofi", name: "Lo-Fi Chillhop", desc: "82 BPM • Piano điện, Bass ấm, Swing" },
  { id: "pop", name: "Modern Pop", desc: "116 BPM • Piano, Guitar sạch, Lead" },
  { id: "ballad", name: "Ballad / Acoustic", desc: "74 BPM • Piano, Dây giao hưởng" },
  { id: "edm", name: "EDM / Synthwave", desc: "128 BPM • Synth Lead, Pad, 4-on-floor" },
  { id: "trap", name: "Hip-Hop / Trap", desc: "140 BPM • Hi-Hat roll, 808 Bass" },
  { id: "jazz", name: "Cafe Jazz", desc: "108 BPM • Rhodes, Contrabass, Sax" },
  { id: "rock", name: "Rock Band", desc: "124 BPM • Guitar Distortion, Organ" },
  { id: "orchestral", name: "Epic Orchestral", desc: "96 BPM • Strings, Brass, Timpani" },
];

export function AiStudioPanel(props: {
  catalog: CatalogData;
  currentNotes: RollNote[];
  bpm: number;
  musicalKey: string;
  scaleType: string;
  onProjectCreated: (proj: ProjectFull, tokensAfter?: number) => void;
  onApplyMix: (mix: Record<string, { volume: number; pan: number }>, tokensAfter?: number) => void;
}) {
  const { catalog, currentNotes, bpm, musicalKey, scaleType, onProjectCreated, onApplyMix } = props;

  const [prompt, setPrompt] = useState("Tạo bản Lo-Fi chill nhẹ nhàng buổi tối với piano điện, bass và trống");
  const [genre, setGenre] = useState("lofi");
  const [targetBpm, setTargetBpm] = useState(82);
  const [targetKey, setTargetKey] = useState("C");
  const [targetScale, setTargetScale] = useState("minor");
  const [bars, setBars] = useState(16);
  const [complexity, setComplexity] = useState<"simple" | "standard" | "rich">("standard");
  const [selectedInsts, setSelectedInsts] = useState<string[]>(["electric_piano", "acoustic_bass", "drums", "flutes"]);
  const [projectName, setProjectName] = useState("");
  const [useLlm, setUseLlm] = useState(false);
  const [geminiKey, setGeminiKey] = useState("");
  const [estimate, setEstimate] = useState<WorkloadEstimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Copilot state
  const [copilotQ, setCopilotQ] = useState("Phân tích bản nhạc hiện tại và gợi ý cách mix & thêm hợp âm hay hơn");
  const [copilotReply, setCopilotReply] = useState<string | null>(null);
  const [suggestedMix, setSuggestedMix] = useState<Record<string, { volume: number; pan: number }>>({});
  const [copilotBusy, setCopilotBusy] = useState(false);

  useEffect(() => {
    let cancel = false;
    estimateTokens("ai_compose", {
      bars,
      tracks_count: selectedInsts.length || 4,
      complexity,
      use_llm: useLlm,
    })
      .then((res) => { if (!cancel) setEstimate(res); })
      .catch(() => {});
    return () => { cancel = true; };
  }, [bars, selectedInsts.length, complexity, useLlm]);

  const toggleInst = (inst: string) => {
    setSelectedInsts((prev) =>
      prev.includes(inst) ? prev.filter((x) => x !== inst) : [...prev, inst],
    );
  };

  async function handleCompose() {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await aiCompose({
        prompt,
        genre,
        bpm: targetBpm,
        musical_key: targetKey,
        scale_type: targetScale,
        bars,
        beats_per_bar: 4,
        instruments: selectedInsts.length > 0 ? selectedInsts : undefined,
        complexity,
        use_llm: useLlm,
        gemini_api_key: geminiKey || undefined,
        project_name: projectName.trim() || undefined,
      });
      setStatusMsg(`${res.composition.explanation} (Đã trừ ${res.token_charge.tokens_cost} tokens)`);
      onProjectCreated(res.project, res.token_charge.balance_after);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCopilot() {
    setCopilotBusy(true);
    setErrorMsg(null);
    try {
      const res = await aiCopilot({
        notes: currentNotes,
        bpm,
        musical_key: musicalKey,
        scale_type: scaleType,
        question: copilotQ,
        mode: "mix_advisor",
      });
      setCopilotReply(res.reply);
      setSuggestedMix(res.suggested_mix || {});
      if (Object.keys(res.suggested_mix || {}).length > 0) {
        // Let parent update token balance
        onApplyMix({}, res.token_charge.balance_after);
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setCopilotBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* AI Composer */}
      <div className="lg:col-span-7 studio-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Wand2 className="w-5 h-5 text-[#ff5b7a]" />
            <h2 className="text-lg font-bold">AI Music Composer — Sáng tác tự động</h2>
          </div>
          {estimate && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#ff5b7a]/15 border border-[#ff5b7a]/30 px-3 py-1 text-xs font-mono text-[#ff9aac]">
              <Coins className="w-3.5 h-3.5" />
              Chi phí dự kiến: {estimate.total_tokens} tokens
            </span>
          )}
        </div>

        <div>
          <label className="block text-xs text-[#aaacb9] mb-1.5">Mô tả ý tưởng bài nhạc (Tiếng Việt / English)</label>
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            className="w-full rounded-xl bg-[#0b0c10] border border-white/15 px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#ff5b7a]"
            placeholder="Ví dụ: Tạo beat Trap 140 BPM giọng Rê thứ kịch tính..."
          />
        </div>

        <div>
          <label className="block text-xs text-[#aaacb9] mb-1.5">Phong cách nhanh (Genre Presets)</label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {GENRE_CARDS.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setGenre(g.id)}
                className={`p-2.5 rounded-xl border text-left transition ${
                  genre === g.id
                    ? "bg-[#ff5b7a]/15 border-[#ff5b7a] text-white"
                    : "bg-[#0b0c10] border-white/10 text-[#aaacb9] hover:border-white/25"
                }`}
              >
                <div className="text-xs font-semibold">{g.name}</div>
                <div className="text-[10px] opacity-75 mt-0.5">{g.desc}</div>
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div>
            <label className="block text-[11px] text-[#aaacb9] mb-1">BPM</label>
            <input
              type="number"
              min={50}
              max={220}
              value={targetBpm}
              onChange={(e) => setTargetBpm(Number(e.target.value))}
              className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-2.5 py-2 text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#aaacb9] mb-1">Giọng (Key)</label>
            <select
              value={targetKey}
              onChange={(e) => setTargetKey(e.target.value)}
              className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-2.5 py-2 text-sm"
            >
              {["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"].map((k) => (
                <option key={k} value={k}>{k}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[#aaacb9] mb-1">Âm giai (Scale)</label>
            <select
              value={targetScale}
              onChange={(e) => setTargetScale(e.target.value)}
              className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-2.5 py-2 text-sm"
            >
              {catalog.scales.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[#aaacb9] mb-1">Số ô nhịp</label>
            <select
              value={bars}
              onChange={(e) => setBars(Number(e.target.value))}
              className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-2.5 py-2 text-sm font-mono"
            >
              {[8, 16, 24, 32, 48, 64].map((b) => (
                <option key={b} value={b}>{b} bars</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[#aaacb9] mb-1">Độ phức tạp</label>
            <select
              value={complexity}
              onChange={(e) => setComplexity(e.target.value as "simple" | "standard" | "rich")}
              className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-2.5 py-2 text-sm"
            >
              <option value="simple">Tối giản</option>
              <option value="standard">Chuẩn</option>
              <option value="rich">Giàu hòa âm</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block text-xs text-[#aaacb9] mb-1.5">Chọn dàn nhạc cụ ({selectedInsts.length} đã chọn)</label>
          <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-2 rounded-xl bg-[#0b0c10] border border-white/10">
            {catalog.instruments.map((inst) => {
              const active = selectedInsts.includes(inst);
              return (
                <button
                  key={inst}
                  type="button"
                  onClick={() => toggleInst(inst)}
                  className={`px-2.5 py-1 rounded-md text-xs transition ${
                    active
                      ? "bg-[#4ad295]/20 border border-[#4ad295] text-[#4ad295]"
                      : "bg-white/5 border border-transparent text-[#aaacb9] hover:text-white"
                  }`}
                >
                  {catalog.instrument_labels[inst] ?? inst}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
          <div>
            <label className="block text-[11px] text-[#aaacb9] mb-1">Tên bài hát (tự chống trùng)</label>
            <input
              type="text"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="Để trống để AI tự đặt tên"
              className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-[#aaacb9] cursor-pointer">
              <input
                type="checkbox"
                checked={useLlm}
                onChange={(e) => setUseLlm(e.target.checked)}
                className="accent-[#ff5b7a]"
              />
              <span>Dùng Gemini API suy luận (+8 token)</span>
            </label>
          </div>
        </div>

        {useLlm && (
          <input
            type="password"
            value={geminiKey}
            onChange={(e) => setGeminiKey(e.target.value)}
            placeholder="GEMINI_API_KEY (tùy chọn nếu đã cấu hình ở server .env)"
            className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 text-xs font-mono"
          />
        )}

        {estimate && (
          <div className="rounded-xl bg-[#0b0c10] border border-white/10 p-3 text-xs space-y-1">
            <div className="font-semibold text-[#aaacb9]">Bảng tính Token theo khối lượng công việc:</div>
            {estimate.breakdown.map((b, i) => (
              <div key={i} className="flex justify-between text-[#d5d7e2]">
                <span>• {b.label}</span>
                <span className="font-mono">{b.tokens} tokens</span>
              </div>
            ))}
            {estimate.discount_rate > 0 && (
              <div className="flex justify-between text-[#4ad295]">
                <span>• Ưu đãi gói Studio Master</span>
                <span className="font-mono">-{Math.round(estimate.discount_rate * 100)}%</span>
              </div>
            )}
          </div>
        )}

        {errorMsg && <div className="p-3 rounded-lg bg-[#ff5b7a]/10 border border-[#ff5b7a]/40 text-xs text-[#ff9aac]">{errorMsg}</div>}
        {statusMsg && <div className="p-3 rounded-lg bg-[#4ad295]/10 border border-[#4ad295]/40 text-xs text-[#4ad295]">{statusMsg}</div>}

        <button
          type="button"
          disabled={busy || (estimate !== null && !estimate.sufficient)}
          onClick={() => void handleCompose()}
          className="w-full py-3 rounded-xl bg-gradient-to-r from-[#ff5b7a] to-[#ff8a5c] text-white font-semibold text-sm flex items-center justify-center gap-2 hover:opacity-95 disabled:opacity-50"
        >
          <Sparkles className="w-4 h-4" />
          {busy ? "AI đang sáng tác & phối khí..." : `Sáng tác bài nhạc mới (${estimate?.total_tokens ?? "..."} tokens)`}
        </button>
      </div>

      {/* AI Copilot & Auto-Mix */}
      <div className="lg:col-span-5 studio-card p-5 flex flex-col justify-between space-y-4">
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Bot className="w-5 h-5 text-[#4ad295]" />
            <h2 className="text-lg font-bold">AI Mixing &amp; Harmony Copilot</h2>
          </div>
          <p className="text-xs text-[#aaacb9]">
            Trợ lý AI đọc trực tiếp các nốt nhạc trên Piano Roll hiện tại ({currentNotes.length} nốt, {bpm} BPM, {musicalKey} {scaleType}) để tư vấn hòa âm, cân bằng âm lượng &amp; không gian stereo.
          </p>

          <textarea
            rows={3}
            value={copilotQ}
            onChange={(e) => setCopilotQ(e.target.value)}
            className="w-full rounded-xl bg-[#0b0c10] border border-white/15 px-3 py-2.5 text-sm outline-none focus:border-[#4ad295]"
          />

          <div className="flex flex-wrap gap-2">
            {[
              "Phân tích bản nhạc & gợi ý nhạc cụ còn thiếu",
              "Gợi ý tiến trình hợp âm cho giai điệu này",
              "Tối ưu EQ, Pan & âm lượng Auto-Mix",
            ].map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setCopilotQ(q)}
                className="text-[11px] px-2.5 py-1 rounded-full bg-white/5 hover:bg-white/10 text-[#aaacb9]"
              >
                {q}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={copilotBusy}
            onClick={() => void handleCopilot()}
            className="w-full py-2.5 rounded-xl bg-[#4ad295]/20 border border-[#4ad295]/40 text-[#4ad295] font-semibold text-sm hover:bg-[#4ad295]/30 transition disabled:opacity-50"
          >
            {copilotBusy ? "Đang phân tích..." : "Hỏi AI Copilot (~5 tokens)"}
          </button>

          {copilotReply && (
            <div className="rounded-xl bg-[#0b0c10] border border-white/10 p-4 space-y-3 text-sm text-[#e4e6ef]">
              <p className="leading-relaxed whitespace-pre-wrap">{copilotReply}</p>
              {Object.keys(suggestedMix).length > 0 && (
                <button
                  type="button"
                  onClick={() => onApplyMix(suggestedMix)}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#4ad295] text-[#0b0c10] text-xs font-bold"
                >
                  <Sliders className="w-3.5 h-3.5" />
                  Áp dụng Auto-Mix vào Mixer ngay
                </button>
              )}
            </div>
          )}
        </div>

        <div className="rounded-xl bg-white/5 p-3 text-xs text-[#aaacb9]">
          Mẹo: Sau khi tạo xong bản nhạc AI, bạn có thể chuyển sang tab <strong className="text-white">DAW &amp; Piano Roll</strong> để chỉnh từng nốt, ghép thêm trống hoặc xuất thẳng ra MP3/WAV/PDF!
        </div>
      </div>
    </div>
  );
}

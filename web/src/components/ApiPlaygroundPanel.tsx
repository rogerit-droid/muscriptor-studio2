import { useEffect, useState } from "react";
import { apiFetch, saveBlobToDisk } from "../api";
import type { ApiJobItem, ApiKeyItem } from "../types";
import {
  Check,
  Code2,
  Copy,
  Key,
  Play,
  Plus,
  Rocket,
  Terminal,
  Trash2,
  Workflow,
} from "lucide-react";

const PLAYGROUND_ENDPOINTS: Record<string, { label: string; sample: Record<string, unknown> }> = {
  "/api/v1/music/generate": {
    label: "POST /api/v1/music/generate (Suno V5 Text-to-Music)",
    sample: {
      prompt: "Bản Lo-Fi chill đêm khuya với piano điện ấm và tiếng mưa nhẹ",
      style: "Lo-Fi Chillhop, 82 BPM",
      instrumental: false,
      vocal_gender: "female",
      model_version: "suno-v5",
      duration_s: 24,
    },
  },
  "/api/v1/music/lyrics": {
    label: "POST /api/v1/music/lyrics (AI Lyrics Generator)",
    sample: {
      topic: "Chuyến tàu đêm đi qua những thành phố rực sáng",
      style: "Synthwave Pop",
      language: "vi",
    },
  },
  "/api/ai/compose": {
    label: "POST /api/ai/compose (Multi-Track MIDI Composer)",
    sample: {
      prompt: "Epic orchestral trailer 110 BPM",
      bars: 16,
    },
  },
};

export function ApiPlaygroundPanel(props: {
  onBalanceUpdate: (balance: number) => void;
}) {
  const { onBalanceUpdate } = props;
  const [endpoint, setEndpoint] = useState("/api/v1/music/generate");
  const [payloadText, setPayloadText] = useState(
    JSON.stringify(PLAYGROUND_ENDPOINTS["/api/v1/music/generate"].sample, null, 2),
  );
  const [mode, setMode] = useState<"local" | "apibox_proxy">("local");
  const [apiBoxKey, setApiBoxKey] = useState("");
  const [apiBoxUrl, setApiBoxUrl] = useState("https://api.box/v1");
  const [respData, setRespData] = useState<Record<string, unknown> | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Keys & Jobs
  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [newKeyName, setNewKeyName] = useState("n8n / Vercel Automation");
  const [createdRawKey, setCreatedRawKey] = useState<string | null>(null);
  const [jobs, setJobs] = useState<ApiJobItem[]>([]);
  const [snippetTab, setSnippetTab] = useState<"curl" | "python" | "js">("curl");
  const [copied, setCopied] = useState(false);

  // Automation Pipeline state
  const [pipeTopic, setPipeTopic] = useState("Bình minh trên đỉnh núi sương mù");
  const [pipeStyle, setPipeStyle] = useState("V-Pop Acoustic Ballad, Piano, Strings");
  const [pipeInst, setPipeInst] = useState(false);
  const [pipeBusy, setPipeBusy] = useState(false);
  const [pipeResult, setPipeResult] = useState<{
    song: { title: string; audio_b64: string; duration_s: number };
    stems_generated: string[];
    exports: { format: string; filename: string; size_bytes: number; data_b64?: string }[];
    latency_ms: number;
  } | null>(null);

  const refreshHub = () => {
    apiFetch<{ keys: ApiKeyItem[] }>("/api/keys").then((r) => setKeys(r.keys)).catch(() => {});
    apiFetch<{ jobs: ApiJobItem[] }>("/api/v1/jobs").then((r) => setJobs(r.jobs)).catch(() => {});
  };

  useEffect(() => {
    refreshHub();
  }, []);

  async function handleRunPlayground() {
    setBusy(true);
    setError(null);
    try {
      const parsed = JSON.parse(payloadText);
      const res = await apiFetch<{
        result: Record<string, unknown>;
        latency_ms: number;
        tokens_cost: number;
      }>("/api/v1/playground/execute", {
        method: "POST",
        body: JSON.stringify({
          endpoint,
          payload: parsed,
          mode,
          api_box_key: apiBoxKey || undefined,
          api_box_url: apiBoxUrl,
        }),
      });
      setRespData(res.result);
      setLatencyMs(res.latency_ms);
      const tc = res.result.token_charge as { balance_after?: number } | undefined;
      if (typeof tc?.balance_after === "number") onBalanceUpdate(tc.balance_after);
      refreshHub();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateKey() {
    const res = await apiFetch<{ key: ApiKeyItem }>("/api/keys", {
      method: "POST",
      body: JSON.stringify({ name: newKeyName }),
    });
    if (res.key.raw_key) setCreatedRawKey(res.key.raw_key);
    refreshHub();
  }

  async function handleRunPipeline() {
    setPipeBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{
        song: { title: string; audio_b64: string; duration_s: number };
        stems_generated: string[];
        exports: { format: string; filename: string; size_bytes: number; data_b64?: string }[];
        latency_ms: number;
        token_charge: { balance_after: number };
      }>("/api/v1/automation/pipeline", {
        method: "POST",
        body: JSON.stringify({
          topic: pipeTopic,
          style: pipeStyle,
          language: "vi",
          vocal_gender: "female",
          instrumental: pipeInst,
          export_formats: ["midi", "wav", "pdf", "musicxml", "json"],
          split_stems: true,
        }),
      });
      setPipeResult(res);
      onBalanceUpdate(res.token_charge.balance_after);
      refreshHub();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPipeBusy(false);
    }
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "https://your-app.vercel.app";
  const keySample = createdRawKey || "ms_live_YOUR_PERSONAL_API_KEY";
  const snippetCode = (() => {
    if (snippetTab === "curl") {
      return `curl -X POST "${origin}${endpoint}" \\\n  -H "X-API-Key: ${keySample}" \\\n  -H "Content-Type: application/json" \\\n  -d '${payloadText.replace(/\n/g, " ")}'`;
    }
    if (snippetTab === "python") {
      return `import requests\n\nresp = requests.post(\n    "${origin}${endpoint}",\n    headers={"X-API-Key": "${keySample}"},\n    json=${payloadText}\n)\nprint(resp.json())`;
    }
    return `const res = await fetch("${origin}${endpoint}", {\n  method: "POST",\n  headers: {\n    "X-API-Key": "${keySample}",\n    "Content-Type": "application/json"\n  },\n  body: JSON.stringify(${payloadText})\n});\nconsole.log(await res.json());`;
  })();

  const downloadB64 = (b64: string, filename: string) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    saveBlobToDisk(new Blob([bin]), filename);
  };

  const audioB64 = typeof respData?.audio_b64 === "string" ? respData.audio_b64 : null;

  return (
    <div className="space-y-5">
      {/* Top: End-to-End One-Click Automation Pipeline */}
      <div className="studio-card p-5 space-y-4 border border-[#4ad295]/30">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Workflow className="w-5 h-5 text-[#4ad295]" />
            <div>
              <h2 className="text-lg font-bold">Auto-Music Pipeline — Tự động hóa 1 chạm</h2>
              <p className="text-xs text-[#aaacb9]">
                Chủ đề → AI viết lời → Tạo nhạc &amp; giọng hát → Tách 4 Stems → Xuất đồng loạt MIDI + WAV + PDF Sheet + MusicXML + JSON
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={pipeBusy}
            onClick={() => void handleRunPipeline()}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#4ad295] to-[#38bdf8] text-[#0b0c10] font-bold text-xs hover:opacity-95 disabled:opacity-50"
          >
            <Rocket className="w-4 h-4" />
            {pipeBusy ? "Đang chạy toàn bộ Pipeline..." : "Chạy Pipeline Tự Động"}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs">
          <input
            type="text"
            value={pipeTopic}
            onChange={(e) => setPipeTopic(e.target.value)}
            placeholder="Chủ đề bài hát..."
            className="sm:col-span-5 rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 text-sm"
          />
          <input
            type="text"
            value={pipeStyle}
            onChange={(e) => setPipeStyle(e.target.value)}
            placeholder="Phong cách nhạc..."
            className="sm:col-span-5 rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 text-sm"
          />
          <label className="sm:col-span-2 flex items-center gap-2 px-3 py-2 rounded-lg bg-[#0b0c10] border border-white/15 cursor-pointer">
            <input type="checkbox" checked={pipeInst} onChange={(e) => setPipeInst(e.target.checked)} className="accent-[#4ad295]" />
            <span>Không lời</span>
          </label>
        </div>

        {pipeResult && (
          <div className="rounded-xl bg-[#0b0c10] border border-white/10 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-[#4ad295]">
                ✓ Hoàn thành "{pipeResult.song.title}" trong {pipeResult.latency_ms}ms • Stems: {pipeResult.stems_generated.join(", ")}
              </span>
            </div>
            <audio controls src={`data:audio/wav;base64,${pipeResult.song.audio_b64}`} className="w-full h-9" />
            <div className="flex flex-wrap gap-2">
              {pipeResult.exports.map((ex) =>
                ex.data_b64 ? (
                  <button
                    key={ex.format}
                    type="button"
                    onClick={() => downloadB64(ex.data_b64!, ex.filename)}
                    className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-mono text-white"
                  >
                    ⬇ {ex.format.toUpperCase()} ({(ex.size_bytes / 1024).toFixed(1)} KB)
                  </button>
                ) : null,
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bottom: API.box Playground + Code Generator + API Keys */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Playground Request/Response */}
        <div className="lg:col-span-7 studio-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Terminal className="w-5 h-5 text-[#ff5b7a]" />
              <h3 className="text-base font-bold">API.box Interactive Playground</h3>
            </div>
            <div className="flex gap-1 bg-[#0b0c10] p-1 rounded-lg border border-white/10 text-xs">
              <button
                type="button"
                onClick={() => setMode("local")}
                className={`px-2.5 py-1 rounded ${mode === "local" ? "bg-[#ff5b7a] text-white" : "text-[#aaacb9]"}`}
              >
                Built-in Engine
              </button>
              <button
                type="button"
                onClick={() => setMode("apibox_proxy")}
                className={`px-2.5 py-1 rounded ${mode === "apibox_proxy" ? "bg-[#38bdf8] text-[#0b0c10] font-bold" : "text-[#aaacb9]"}`}
              >
                API.box Cloud Proxy
              </button>
            </div>
          </div>

          <select
            value={endpoint}
            onChange={(e) => {
              const ep = e.target.value;
              setEndpoint(ep);
              setPayloadText(JSON.stringify(PLAYGROUND_ENDPOINTS[ep].sample, null, 2));
            }}
            className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 text-xs font-mono"
          >
            {Object.entries(PLAYGROUND_ENDPOINTS).map(([k, v]) => (
              <option key={k} value={k}>{v.label}</option>
            ))}
          </select>

          {mode === "apibox_proxy" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <input
                type="text"
                value={apiBoxUrl}
                onChange={(e) => setApiBoxUrl(e.target.value)}
                placeholder="https://api.box/v1"
                className="rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 font-mono"
              />
              <input
                type="password"
                value={apiBoxKey}
                onChange={(e) => setApiBoxKey(e.target.value)}
                placeholder="API_BOX_KEY (tùy chọn nếu đã lưu ở Admin)"
                className="rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 font-mono"
              />
            </div>
          )}

          <div>
            <label className="block text-[11px] text-[#aaacb9] mb-1">JSON Request Body</label>
            <textarea
              rows={7}
              value={payloadText}
              onChange={(e) => setPayloadText(e.target.value)}
              className="w-full rounded-xl bg-[#0b0c10] border border-white/15 p-3 text-xs font-mono text-[#e4e6ef] outline-none focus:border-[#ff5b7a]"
            />
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRunPlayground()}
            className="w-full py-2.5 rounded-xl bg-[#ff5b7a] text-white font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <Play className="w-4 h-4" />
            {busy ? "Đang thực thi API..." : "Send API Request"}
          </button>

          {error && <div className="p-3 rounded-lg bg-[#ff5b7a]/10 border border-[#ff5b7a]/40 text-xs text-[#ff9aac]">{error}</div>}

          {respData && (
            <div className="space-y-2">
              <div className="flex justify-between text-xs font-mono text-[#4ad295]">
                <span>200 OK</span>
                <span>{latencyMs} ms</span>
              </div>
              {audioB64 && (
                <audio controls src={`data:audio/wav;base64,${audioB64}`} className="w-full h-9" />
              )}
              <pre className="rounded-xl bg-[#0b0c10] border border-white/10 p-3 text-[11px] font-mono max-h-52 overflow-auto text-[#d5d7e2]">
                {JSON.stringify({ ...respData, audio_b64: audioB64 ? "<base64_wav_audio>" : undefined }, null, 2)}
              </pre>
            </div>
          )}
        </div>

        {/* Right: Code Snippets + Personal API Keys + Job Log */}
        <div className="lg:col-span-5 space-y-5">
          {/* Code Generator */}
          <div className="studio-card p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold">
                <Code2 className="w-4 h-4 text-[#38bdf8]" />
                <span>Code Snippet Tự Động</span>
              </div>
              <div className="flex gap-1 text-[11px]">
                {(["curl", "python", "js"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setSnippetTab(t)}
                    className={`px-2 py-0.5 rounded uppercase ${
                      snippetTab === t ? "bg-[#38bdf8] text-[#0b0c10] font-bold" : "bg-white/10 text-[#aaacb9]"
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
            <div className="relative">
              <pre className="rounded-xl bg-[#0b0c10] border border-white/10 p-3 text-[11px] font-mono overflow-x-auto text-[#9cdcfe]">
                {snippetCode}
              </pre>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(snippetCode);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
                className="absolute top-2 right-2 p-1.5 rounded bg-white/10 hover:bg-white/20 text-white"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-[#4ad295]" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {/* Personal API Keys */}
          <div className="studio-card p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-bold">
              <Key className="w-4 h-4 text-[#f5b942]" />
              <span>Personal API Keys (cho n8n / Zapier / App riêng)</span>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                className="flex-1 rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={() => void handleCreateKey()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#f5b942] text-[#0b0c10] text-xs font-bold"
              >
                <Plus className="w-3.5 h-3.5" /> Tạo Key
              </button>
            </div>
            {createdRawKey && (
              <div className="p-2.5 rounded-lg bg-[#4ad295]/15 border border-[#4ad295]/40 text-[11px] font-mono break-all text-[#4ad295]">
                Key mới (chỉ hiện 1 lần): {createdRawKey}
              </div>
            )}
            <div className="space-y-1.5 max-h-28 overflow-y-auto">
              {keys.map((k) => (
                <div key={k.id} className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-[#0b0c10] text-xs">
                  <div>
                    <span className="font-semibold text-white">{k.name}</span>
                    <span className="ml-2 font-mono text-[#8e92a4]">{k.key_prefix}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void apiFetch(`/api/keys/${k.id}`, { method: "DELETE" }).then(refreshHub)}
                    className="text-[#ff8a9f] hover:text-white"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Jobs Log */}
          {jobs.length > 0 && (
            <div className="studio-card p-4 space-y-2">
              <div className="text-xs font-bold text-[#aaacb9]">API Jobs Log gần đây</div>
              <div className="space-y-1 max-h-28 overflow-y-auto text-[11px] font-mono">
                {jobs.slice(0, 8).map((j) => (
                  <div key={j.id} className="flex justify-between text-[#d5d7e2] bg-[#0b0c10] px-2.5 py-1 rounded">
                    <span className="truncate max-w-[190px]">{j.endpoint}</span>
                    <span className="text-[#4ad295]">{j.latency_ms}ms • {j.tokens_cost}t</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

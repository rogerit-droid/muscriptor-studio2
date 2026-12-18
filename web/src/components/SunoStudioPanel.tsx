import { useEffect, useState } from "react";
import { apiFetch, getStoredToken, loadProject, saveBlobToDisk } from "../api";
import { LANGUAGES, tr, type LangCode } from "../i18n";
import type { PersonaItem, ProjectFull, RollNote, SunoSong } from "../types";
import {
  ArrowRightLeft,
  Coins,
  Disc,
  Download,
  FastForward,
  Music4,
  RefreshCw,
  Sparkles,
  UserCheck,
} from "lucide-react";

const STYLE_CHIPS = [
  "V-Pop Emotional Ballad, Piano, Strings",
  "Lo-Fi Chillhop, Electric Piano, Warm Vinyl",
  "1980s Synthwave, Driving Bass, Analog Synths",
  "Modern Trap, 808 Sub Bass, Rapid Hi-Hats",
  "Acoustic Cafe Jazz, Saxophone, Upright Bass",
  "Epic Orchestral Trailer, Brass, Timpani",
  "EDM Future Bass, Supersaw Lead, 128 BPM",
  "J-Pop Anime Rock, Clean Guitar, Energetic Drums",
];

const META_TAGS = ["[Intro]", "[Verse 1]", "[Pre-Chorus]", "[Chorus]", "[Verse 2]", "[Bridge]", "[Guitar Solo]", "[Outro]"];

export function SunoStudioPanel(props: {
  lang: LangCode;
  pianoRollTitle: string;
  pianoRollBpm: number;
  pianoRollKey: string;
  pianoRollScale: string;
  pianoRollNotes: RollNote[];
  onOpenProjectInDaw: (proj: ProjectFull) => void;
  onBalanceUpdate: (balance: number) => void;
}) {
  const {
    lang,
    pianoRollTitle,
    pianoRollBpm,
    pianoRollKey,
    pianoRollScale,
    pianoRollNotes,
    onOpenProjectInDaw,
    onBalanceUpdate,
  } = props;

  const [customMode, setCustomMode] = useState(true);
  const [prompt, setPrompt] = useState("Một bản ballad cảm xúc về thành phố rực sáng trong đêm mưa");
  const [title, setTitle] = useState("");
  const [style, setStyle] = useState("V-Pop Emotional Ballad, Piano, Strings");
  const [lyrics, setLyrics] = useState(
    "[Intro]\n(Dạo piano nhẹ nhàng)\n\n[Verse 1]\nĐêm buông xuống trên con đường quen thuộc\nTừng nốt nhạc khẽ vang lên trong không gian\n\n[Chorus]\nHãy cất tiếng hát cùng ánh sáng bình minh\nVượt qua giông tố để thấy tim mình bình yên\n\n[Outro]\n(Nhạc nhỏ dần)"
  );
  const [instrumental, setInstrumental] = useState(false);
  const [vocalGender, setVocalGender] = useState<"female" | "male">("female");
  const modelVer = "ace-step-1.5";
  const [durationS, setDurationS] = useState(32);
  const [weirdness, setWeirdness] = useState(0.35);
  const [styleInfluence, setStyleInfluence] = useState(0.75);
  const [singLang, setSingLang] = useState<LangCode>(lang);
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>("");

  const [songs, setSongs] = useState<SunoSong[]>([]);
  const [personas, setPersonas] = useState<PersonaItem[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [activeSong, setActiveSong] = useState<SunoSong | null>(null);


  useEffect(() => {
    apiFetch<{ songs: SunoSong[]; personas: PersonaItem[] }>("/api/songs")
      .then((res) => {
        setSongs(res.songs);
        setPersonas(res.personas);
        if (!activeSong && res.songs.length > 0) setActiveSong(res.songs[0]);
      })
      .catch(() => {});
  }, []);





  function importFromPianoRoll() {
    const insts = Array.from(new Set(pianoRollNotes.map((n) => n.instrument))).join(", ");
    setTitle(pianoRollTitle || "AuraSonic Arrangement");
    setStyle(`${pianoRollBpm} BPM, Key ${pianoRollKey} ${pianoRollScale}, ${insts || "Piano & Synth"}`);
    setPrompt(`Phát triển ca khúc dựa trên bản phối ${pianoRollTitle} (${pianoRollBpm} BPM, giọng ${pianoRollKey} ${pianoRollScale}, ${pianoRollNotes.length} nốt)`);
    setCustomMode(true);
    setInfoMsg(`Đã chuyển bản phối "${pianoRollTitle}" (${pianoRollNotes.length} nốt, ${pianoRollBpm} BPM) sang AuraSonic AI Song Studio!`);
  }

  async function handleCreateSong() {
    setBusy("create");
    setError(null);
    setInfoMsg("Đang gửi tác vụ vào hàng đợi ACE-Step 1.5...");
    try {
      const queued = await apiFetch<{
        job_id: string;
        status: string;
        quota: { used: number; limit: number; remaining: number };
        token_charge: { balance_after: number };
      }>(instrumental ? "/api/v1/music/instrumental" : "/api/v1/music/song", {
        method: "POST",
        body: JSON.stringify({
          prompt,
          title,
          style,
          lyrics: instrumental ? "" : lyrics,
          custom_mode: customMode,
          instrumental,
          vocal_gender: vocalGender,
          vocal_language: singLang,
          model_version: modelVer,
          duration_s: durationS,
          weirdness,
          style_influence: styleInfluence,
          persona_id: selectedPersonaId || null,
        }),
      });

      let completed: {
        status: string;
        song?: SunoSong;
        token_charge?: { balance_after: number };
        quota?: { used: number; limit: number; remaining: number };
        queue_position?: number | null;
        eta_seconds?: number | null;
        error?: string;
      } | null = null;

      // Poll the durable Firestore job; each request is short and safe for Vercel Hobby.
      for (let attempt = 0; attempt < 120; attempt += 1) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 3000));
        completed = await apiFetch<NonNullable<typeof completed>>(
          `/api/v1/music/jobs/${queued.job_id}`,
        );
        if (completed.status === "completed" && completed.song) break;
        if (completed.status === "failed") throw new Error(completed.error || "ACE-Step không tạo được bài hát.");
        const queueText = completed.queue_position
          ? ` · vị trí hàng đợi ${completed.queue_position}`
          : "";
        setInfoMsg(`ACE-Step đang ${completed.status === "running" ? "tạo nhạc" : "xếp hàng"}${queueText}. Vui lòng giữ trang này mở.`);
      }

      if (!completed || completed.status !== "completed" || !completed.song) {
        throw new Error(`Tác vụ vẫn đang xử lý. Mã tác vụ: ${queued.job_id}. Vui lòng chờ và không gửi yêu cầu tạo trùng.`);
      }
      onBalanceUpdate(completed.token_charge?.balance_after ?? queued.token_charge.balance_after);
      setSongs((prev) => [completed!.song!, ...prev]);
      setActiveSong(completed.song);
      const quota = completed.quota || queued.quota;
      setInfoMsg(`Đã tạo "${completed.song.title}". Còn ${quota.remaining} / ${quota.limit} lượt miễn phí hôm nay (UTC).`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleExtend(song: SunoSong) {
    setBusy(`ext_${song.id}`);
    setError(null);
    try {
      const res = await apiFetch<{ song: SunoSong; token_charge: { balance_after: number } }>(
        "/api/v1/music/extend",
        { method: "POST", body: JSON.stringify({ song_id: song.id, extra_seconds: 24 }) },
      );
      onBalanceUpdate(res.token_charge.balance_after);
      setSongs((prev) => [res.song, ...prev]);
      setActiveSong(res.song);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleCover(song: SunoSong) {
    const newStyle = window.prompt("Nhập phong cách Cover mới:", "EDM Synthwave 128 BPM");
    if (!newStyle) return;
    setBusy(`cov_${song.id}`);
    setError(null);
    try {
      const res = await apiFetch<{ song: SunoSong; token_charge: { balance_after: number } }>(
        "/api/v1/music/cover",
        { method: "POST", body: JSON.stringify({ song_id: song.id, new_style: newStyle, vocal_gender: vocalGender }) },
      );
      onBalanceUpdate(res.token_charge.balance_after);
      setSongs((prev) => [res.song, ...prev]);
      setActiveSong(res.song);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleSavePersona(song: SunoSong) {
    const name = window.prompt("Đặt tên Persona:", `${song.title} Persona`);
    if (!name) return;
    const res = await apiFetch<{ persona: PersonaItem }>("/api/personas", {
      method: "POST",
      body: JSON.stringify({
        name,
        style: song.style,
        vocal_gender: song.vocal_gender === "instrumental" ? "female" : song.vocal_gender,
        bpm: song.bpm,
        musical_key: song.musical_key,
        instruments: song.metadata?.instruments ?? [],
      }),
    });
    setPersonas((prev) => [res.persona, ...prev]);
  }

  async function handleDownloadSong(song: SunoSong, format: "wav" | "mp3") {
    setBusy(`dl_${format}`);
    setError(null);
    try {
      const token = getStoredToken();
      const headers = new Headers({ "Content-Type": "application/json" });
      if (token) headers.set("Authorization", `Bearer ${token}`);
      const resp = await fetch("/api/v1/music/download", {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({ audio_b64: song.audio_b64, title: song.title, format, source_format: song.metadata?.audio_format ?? "wav" }),
      });
      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error(txt);
      }
      const blob = await resp.blob();
      const fname = resp.headers.get("X-Export-Filename") || `${song.title}.${format}`;
      saveBlobToDisk(blob, fname);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left: Suno AI Vocal Publisher */}
      <div className="lg:col-span-5 studio-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Music4 className="w-5 h-5 text-[#ff5b7a]" />
            <h2 className="text-lg font-bold">{tr(lang, "sunoTitle")}</h2>
          </div>
          <button
            type="button"
            onClick={() => setCustomMode((c) => !c)}
            className={`px-3 py-1 rounded-full text-xs font-bold border transition ${
              customMode
                ? "bg-[#ff5b7a] border-[#ff5b7a] text-white"
                : "bg-white/5 border-white/15 text-[#aaacb9]"
            }`}
          >
            {customMode ? "Custom Mode" : "Simple Mode"}
          </button>
        </div>

        {/* One-click import from Piano Roll */}
        <button
          type="button"
          onClick={importFromPianoRoll}
          className="w-full py-2 px-3 rounded-xl bg-[#38bdf8]/15 border border-[#38bdf8]/40 text-[#38bdf8] text-xs font-bold flex items-center justify-center gap-2 hover:bg-[#38bdf8]/25 transition"
        >
          <ArrowRightLeft className="w-3.5 h-3.5" />
          {tr(lang, "importFromRoll")} ({pianoRollNotes.length} nốt • {pianoRollBpm} BPM)
        </button>

        {!instrumental && (
          <div className="rounded-xl bg-[#4ad295]/10 border border-[#4ad295]/30 p-3 text-xs text-[#b8f5d6]">
            Chế độ này gửi lời bài hát trực tiếp đến ACE-Step 1.5 để tạo giọng hát theo giai điệu. Không dùng đọc lời bằng trình duyệt làm vocal.
          </div>
        )}

        {/* Separate products: sung song vs instrumental */}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => setInstrumental(false)}
            className={`rounded-xl border px-3 py-3 text-left text-xs font-bold transition ${!instrumental ? "bg-[#ff5b7a]/15 border-[#ff5b7a] text-white" : "bg-white/5 border-white/10 text-[#aaacb9]"}`}>
            <span className="block text-sm">🎤 Ca khúc có ca sĩ AI</span>
            <span className="block mt-1 text-[10px] font-normal opacity-75">AI hát lời bài hát thành vocal thực</span>
          </button>
          <button type="button" onClick={() => setInstrumental(true)}
            className={`rounded-xl border px-3 py-3 text-left text-xs font-bold transition ${instrumental ? "bg-[#38bdf8]/15 border-[#38bdf8] text-white" : "bg-white/5 border-white/10 text-[#aaacb9]"}`}>
            <span className="block text-sm">🎹 Nhạc không lời</span>
            <span className="block mt-1 text-[10px] font-normal opacity-75">Chỉ giai điệu và nhạc cụ</span>
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          {!instrumental && (
            <select value={vocalGender} onChange={(e) => setVocalGender(e.target.value as "female" | "male")}
              className="rounded-lg bg-[#0b0c10] border border-white/15 px-2 py-2">
              <option value="female">Ưu tiên giọng ca nữ</option>
              <option value="male">Ưu tiên giọng ca nam</option>
            </select>
          )}
          <select value={singLang} onChange={(e) => setSingLang(e.target.value as LangCode)}
            className="rounded-lg bg-[#0b0c10] border border-white/15 px-2 py-2">
            {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
          </select>
          <div className="rounded-lg bg-white/5 border border-white/10 px-2 py-2 text-[#4ad295] font-semibold">
            ACE-Step 1.5 · Open-source
          </div>
        </div>

        {personas.length > 0 && (
          <select
            value={selectedPersonaId}
            onChange={(e) => setSelectedPersonaId(e.target.value)}
            className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 text-xs"
          >
            <option value="">— Persona (phong cách ca sĩ) —</option>
            {personas.map((p) => (
              <option key={p.id} value={p.id}>{p.name} ({p.style})</option>
            ))}
          </select>
        )}

        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-xs text-[#aaacb9]">Chủ đề / Prompt</label>

          </div>
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            className="w-full rounded-xl bg-[#0b0c10] border border-white/15 px-3 py-2 text-sm outline-none focus:border-[#ff5b7a]"
          />
        </div>

        {customMode && !instrumental && (
          <>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Tên bài hát (chống trùng Slug + Base36)..."
              className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 text-sm"
            />
            <div>
              <div className="flex flex-wrap gap-1 mb-1.5">
                {META_TAGS.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setLyrics((l) => (l ? `${l}\n${tag}\n` : `${tag}\n`))}
                    className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] font-mono text-[#ff9aac]"
                  >
                    {tag}
                  </button>
                ))}
              </div>
              <textarea
                rows={4}
                value={lyrics}
                onChange={(e) => setLyrics(e.target.value)}
                className="w-full rounded-xl bg-[#0b0c10] border border-white/15 px-3 py-2 text-xs font-mono leading-relaxed outline-none focus:border-[#ff5b7a]"
              />
            </div>
          </>
        )}

        <div>
          <input
            type="text"
            value={style}
            onChange={(e) => setStyle(e.target.value)}
            className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 text-xs"
          />
          <div className="flex flex-wrap gap-1.5 mt-2">
            {STYLE_CHIPS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStyle(s)}
                className="px-2 py-0.5 rounded-full bg-white/5 hover:bg-white/15 text-[10px] text-[#aaacb9]"
              >
                {s.split(",")[0]}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 text-[11px] text-[#aaacb9]">
          <label>
            Thời lượng: {durationS}s
            <input type="range" min={16} max={90} step={4} value={durationS} onChange={(e) => setDurationS(Number(e.target.value))} className="w-full accent-[#38bdf8]" />
          </label>
          <label>
            Weirdness: {Math.round(weirdness * 100)}%
            <input type="range" min={0} max={1} step={0.05} value={weirdness} onChange={(e) => setWeirdness(Number(e.target.value))} className="w-full accent-[#ff5b7a]" />
          </label>
          <label>
            Style: {Math.round(styleInfluence * 100)}%
            <input type="range" min={0} max={1} step={0.05} value={styleInfluence} onChange={(e) => setStyleInfluence(Number(e.target.value))} className="w-full accent-[#4ad295]" />
          </label>
        </div>

        {error && <div className="p-3 rounded-lg bg-[#ff5b7a]/10 border border-[#ff5b7a]/40 text-xs text-[#ff9aac]">{error}</div>}
        {infoMsg && <div className="p-3 rounded-lg bg-[#4ad295]/10 border border-[#4ad295]/40 text-xs text-[#4ad295]">{infoMsg}</div>}

        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleCreateSong()}
          className="w-full py-3 rounded-xl bg-gradient-to-r from-[#ff5b7a] to-[#ff8a5c] text-white font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <Sparkles className="w-4 h-4" />
          {busy === "create"
            ? (instrumental ? "Đang tạo nhạc không lời..." : "Đang tạo ca khúc có giọng hát AI...")
            : instrumental
              ? "Tạo Nhạc Không Lời · Miễn phí trong quota"
              : "Tạo Ca Khúc Có Ca Sĩ AI · Miễn phí trong quota"}
        </button>
      </div>

      {/* Right: Song Feed + Player + MP3/WAV Download */}
      <div className="lg:col-span-7 space-y-4">
        {activeSong && (
          <div className="studio-card p-5 space-y-4">
            <div className="flex flex-col sm:flex-row gap-4">
              <div
                className="w-32 h-32 rounded-2xl overflow-hidden shrink-0 border border-white/10"
                dangerouslySetInnerHTML={{ __html: activeSong.cover_svg }}
              />
              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-xl font-bold text-white truncate">{activeSong.title}</h3>
                    <p className="text-xs text-[#aaacb9]">{activeSong.style}</p>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-white/10 font-mono text-[10px] text-[#4ad295]">
                    {activeSong.model_version}
                  </span>
                </div>
                <div className="text-xs font-mono text-[#8e92a4]">
                  {activeSong.bpm} BPM • {activeSong.musical_key} • {activeSong.duration_s}s • {activeSong.vocal_gender}
                </div>
                <audio
                  controls
                  src={`data:${activeSong.metadata?.audio_format === "mp3" ? "audio/mpeg" : "audio/wav"};base64,${activeSong.audio_b64}`}
                  className="w-full h-9"
                />
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleDownloadSong(activeSong, "mp3")}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#ff5b7a] text-white text-xs font-bold hover:opacity-90"
                  >
                    <Download className="w-3.5 h-3.5" /> {tr(lang, "downloadMp3")}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleDownloadSong(activeSong, "wav")}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-bold"
                  >
                    <Download className="w-3.5 h-3.5" /> {tr(lang, "downloadWav")}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleExtend(activeSong)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold"
                  >
                    <FastForward className="w-3.5 h-3.5 text-[#ff5b7a]" /> Extend
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleCover(activeSong)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-[#38bdf8]" /> Cover
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSavePersona(activeSong)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold"
                  >
                    <UserCheck className="w-3.5 h-3.5 text-[#f5b942]" /> Persona
                  </button>
                  {activeSong.project_id && (
                    <button
                      type="button"
                      onClick={() =>
                        void loadProject(activeSong.project_id!).then((r) => onOpenProjectInDaw(r.project))
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#4ad295] text-[#0b0c10] text-xs font-bold"
                    >
                      <Disc className="w-3.5 h-3.5" /> Mở DAW
                    </button>
                  )}
                </div>
              </div>
            </div>

            {activeSong.lyrics && (
              <div className="rounded-xl bg-[#0b0c10] border border-white/10 p-3.5 max-h-44 overflow-y-auto">
                <pre className="text-xs text-[#e4e6ef] whitespace-pre-wrap font-sans leading-relaxed">
                  {activeSong.lyrics}
                </pre>
              </div>
            )}
          </div>
        )}

        {/* Song Library */}
        <div className="studio-card p-5 space-y-3">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <Coins className="w-4 h-4 text-[#f5b942]" />
            Thư viện ca khúc Suno ({songs.length})
          </h3>
          {songs.length === 0 ? (
            <div className="text-center py-8 text-xs text-[#8e92a4]">
              Hãy lấy bản phối từ Piano Roll hoặc nhập chủ đề để xuất bản ca khúc AI!
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-72 overflow-y-auto pr-1">
              {songs.map((s) => (
                <div
                  key={s.id}
                  onClick={() => setActiveSong(s)}
                  className={`rounded-xl border p-3 flex items-center gap-3 cursor-pointer transition ${
                    activeSong?.id === s.id
                      ? "bg-[#ff5b7a]/15 border-[#ff5b7a]"
                      : "bg-[#0b0c10] border-white/10 hover:border-white/25"
                  }`}
                >
                  <div
                    className="w-12 h-12 rounded-lg overflow-hidden shrink-0"
                    dangerouslySetInnerHTML={{ __html: s.cover_svg }}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white truncate">{s.title}</div>
                    <div className="text-[10px] text-[#8e92a4] truncate">{s.style}</div>
                    <div className="text-[10px] font-mono text-[#4ad295] mt-0.5">
                      {s.bpm} BPM • {s.duration_s}s
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

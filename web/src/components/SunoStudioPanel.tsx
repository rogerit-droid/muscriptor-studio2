import { useEffect, useRef, useState } from "react";
import { apiFetch, estimateTokens, getStoredToken, loadProject, saveBlobToDisk } from "../api";
import type { StudioAudioEngine } from "../audioEngine";
import { LANGUAGES, tr, type LangCode } from "../i18n";
import type { PersonaItem, ProjectFull, RollNote, SunoSong, WorkloadEstimate } from "../types";
import {
  ArrowRightLeft,
  Coins,
  Disc,
  Download,
  FastForward,
  Music4,
  Radio,
  RefreshCw,
  Sparkles,
  Square,
  UserCheck,
  Wand2,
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
  isAdminFree: boolean;
  audio: StudioAudioEngine;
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
    isAdminFree,
    audio,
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
  const [modelVer, setModelVer] = useState<"suno-v5" | "suno-v4.5" | "suno-v4.0">("suno-v5");
  const [durationS, setDurationS] = useState(32);
  const [weirdness, setWeirdness] = useState(0.35);
  const [styleInfluence, setStyleInfluence] = useState(0.75);
  const [singLang, setSingLang] = useState<LangCode>(lang);
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>("");

  const [songs, setSongs] = useState<SunoSong[]>([]);
  const [personas, setPersonas] = useState<PersonaItem[]>([]);
  const [estimate, setEstimate] = useState<WorkloadEstimate | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [activeSong, setActiveSong] = useState<SunoSong | null>(null);

  // Web Audio + Web Speech API rhythm-synced preview
  const [syncPlaying, setSyncPlaying] = useState(false);
  const [activeLineIdx, setActiveLineIdx] = useState<number>(-1);
  const syncTimerRef = useRef<number | null>(null);

  useEffect(() => {
    apiFetch<{ songs: SunoSong[]; personas: PersonaItem[] }>("/api/songs")
      .then((res) => {
        setSongs(res.songs);
        setPersonas(res.personas);
        if (!activeSong && res.songs.length > 0) setActiveSong(res.songs[0]);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    estimateTokens("suno_generate", {
      duration_s: durationS,
      instrumental,
      model_version: modelVer,
    })
      .then(setEstimate)
      .catch(() => {});
  }, [durationS, instrumental, modelVer]);

  useEffect(() => {
    return () => {
      stopSyncedPreview();
    };
  }, []);

  function importFromPianoRoll() {
    const insts = Array.from(new Set(pianoRollNotes.map((n) => n.instrument))).join(", ");
    setTitle(pianoRollTitle || "AuraSonic Arrangement");
    setStyle(`${pianoRollBpm} BPM, Key ${pianoRollKey} ${pianoRollScale}, ${insts || "Piano & Synth"}`);
    setPrompt(`Phát triển ca khúc dựa trên bản phối ${pianoRollTitle} (${pianoRollBpm} BPM, giọng ${pianoRollKey} ${pianoRollScale}, ${pianoRollNotes.length} nốt)`);
    setCustomMode(true);
    setInfoMsg(`Đã chuyển bản phối "${pianoRollTitle}" (${pianoRollNotes.length} nốt, ${pianoRollBpm} BPM) sang Suno AI Vocal Publisher!`);
  }

  function stopSyncedPreview() {
    if (syncTimerRef.current !== null) {
      window.clearInterval(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    audio.stop();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSyncPlaying(false);
    setActiveLineIdx(-1);
  }

  function startSyncedPreview() {
    if (syncPlaying) {
      stopSyncedPreview();
      return;
    }
    const textSource = activeSong?.lyrics || lyrics;
    const lines = textSource
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !/^\[.*\]$/.test(l) && !/^\(.*\)$/.test(l));

    const beatSec = 60 / Math.max(40, pianoRollBpm || 110);
    const barSec = beatSec * 4;

    audio.stop();
    audio.play();
    setSyncPlaying(true);

    if (!lines.length || !("speechSynthesis" in window)) return;

    const speechLang = LANGUAGES.find((l) => l.code === singLang)?.speechLang || "vi-VN";
    let lastSpokenIdx = -1;

    const speakLine = (idx: number) => {
      if (idx >= lines.length) return;
      const utt = new SpeechSynthesisUtterance(lines[idx]);
      utt.lang = speechLang;
      utt.rate = Math.max(0.8, Math.min(1.25, (pianoRollBpm || 110) / 110));
      utt.pitch = vocalGender === "female" ? 1.18 : 0.84;
      utt.volume = 0.95;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utt);
    };

    speakLine(0);
    setActiveLineIdx(0);
    lastSpokenIdx = 0;

    syncTimerRef.current = window.setInterval(() => {
      const pos = audio.currentTime;
      const idx = Math.floor(pos / barSec);
      if (idx >= lines.length) {
        stopSyncedPreview();
        return;
      }
      if (idx !== lastSpokenIdx) {
        lastSpokenIdx = idx;
        setActiveLineIdx(idx);
        speakLine(idx);
      }
    }, 150);
  }

  async function handleWriteLyrics() {
    setBusy("lyrics");
    setError(null);
    try {
      const res = await apiFetch<{
        title: string;
        lyrics: string;
        token_charge: { balance_after: number };
      }>("/api/v1/music/lyrics", {
        method: "POST",
        body: JSON.stringify({
          topic: prompt || title || "Đêm nhạc cảm xúc",
          style,
          language: singLang,
        }),
      });
      setLyrics(res.lyrics);
      if (!title) setTitle(res.title);
      setCustomMode(true);
      onBalanceUpdate(res.token_charge.balance_after);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function handleCreateSong() {
    setBusy("create");
    setError(null);
    setInfoMsg(null);
    try {
      const res = await apiFetch<{
        song: SunoSong;
        project: ProjectFull;
        token_charge: { balance_after: number };
      }>("/api/v1/music/generate", {
        method: "POST",
        body: JSON.stringify({
          prompt,
          title,
          style,
          lyrics,
          custom_mode: customMode,
          instrumental,
          vocal_gender: vocalGender,
          model_version: modelVer,
          duration_s: durationS,
          weirdness,
          style_influence: styleInfluence,
          persona_id: selectedPersonaId || null,
        }),
      });
      onBalanceUpdate(res.token_charge.balance_after);
      setSongs((prev) => [res.song, ...prev]);
      setActiveSong(res.song);
      setInfoMsg(`Đã tạo ca khúc "${res.song.title}" thành công!`);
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
        body: JSON.stringify({ audio_b64: song.audio_b64, title: song.title, format }),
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

  const singableLines = (activeSong?.lyrics || lyrics)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^\[.*\]$/.test(l) && !/^\(.*\)$/.test(l));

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

        {/* Live Web Audio + Web Speech Sync Preview */}
        <div className="rounded-xl bg-[#0b0c10] border border-white/10 p-3 space-y-2">
          <button
            type="button"
            onClick={startSyncedPreview}
            className={`w-full py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-2 transition ${
              syncPlaying
                ? "bg-[#ff5b7a] text-white animate-pulse"
                : "bg-[#4ad295]/20 border border-[#4ad295]/40 text-[#4ad295] hover:bg-[#4ad295]/30"
            }`}
          >
            {syncPlaying ? <Square className="w-3.5 h-3.5" /> : <Radio className="w-3.5 h-3.5" />}
            {syncPlaying ? tr(lang, "stopSyncPreview") : tr(lang, "syncPreviewBtn")}
          </button>
          {syncPlaying && activeLineIdx >= 0 && singableLines[activeLineIdx] && (
            <div className="text-center text-xs font-semibold text-[#ff9aac] py-1">
              ♪ {singableLines[activeLineIdx]} ♪
            </div>
          )}
        </div>

        {/* Model + Vocal + Language */}
        <div className="grid grid-cols-3 gap-2 text-xs">
          <select
            value={modelVer}
            onChange={(e) => setModelVer(e.target.value as typeof modelVer)}
            className="rounded-lg bg-[#0b0c10] border border-white/15 px-2 py-2 font-mono"
          >
            <option value="suno-v5">Suno v5.0</option>
            <option value="suno-v4.5">Suno v4.5</option>
            <option value="suno-v4.0">Suno v4.0</option>
          </select>
          <select
            value={instrumental ? "inst" : vocalGender}
            onChange={(e) => {
              if (e.target.value === "inst") setInstrumental(true);
              else {
                setInstrumental(false);
                setVocalGender(e.target.value as "female" | "male");
              }
            }}
            className="rounded-lg bg-[#0b0c10] border border-white/15 px-2 py-2"
          >
            <option value="female">Giọng Nữ</option>
            <option value="male">Giọng Nam</option>
            <option value="inst">Instrumental</option>
          </select>
          <select
            value={singLang}
            onChange={(e) => setSingLang(e.target.value as LangCode)}
            className="rounded-lg bg-[#0b0c10] border border-white/15 px-2 py-2"
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>{l.label}</option>
            ))}
          </select>
        </div>

        {personas.length > 0 && (
          <select
            value={selectedPersonaId}
            onChange={(e) => setSelectedPersonaId(e.target.value)}
            className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 text-xs"
          >
            <option value="">— Persona (Voice &amp; Style DNA) —</option>
            {personas.map((p) => (
              <option key={p.id} value={p.id}>{p.name} ({p.style})</option>
            ))}
          </select>
        )}

        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-xs text-[#aaacb9]">Chủ đề / Prompt</label>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleWriteLyrics()}
              className="inline-flex items-center gap-1 text-[11px] text-[#4ad295] hover:underline"
            >
              <Wand2 className="w-3 h-3" />
              {busy === "lyrics" ? "..." : "AI Viết Lời"}
            </button>
          </div>
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            className="w-full rounded-xl bg-[#0b0c10] border border-white/15 px-3 py-2 text-sm outline-none focus:border-[#ff5b7a]"
          />
        </div>

        {customMode && (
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
            ? "Đang sáng tác nhạc & giọng hát..."
            : isAdminFree
              ? "Tạo Ca Khúc Hoàn Chỉnh (ADMIN FREE — 0 Tokens)"
              : `Tạo Ca Khúc (${estimate?.total_tokens ?? "..."} tokens)`}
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
                  src={`data:audio/wav;base64,${activeSong.audio_b64}`}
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

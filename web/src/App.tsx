import { useEffect, useRef, useState } from "react";
import { firebaseAuth } from "./lib/firebase";
import {
  checkProjectName,
  fetchCatalog,
  fetchMe,
  logoutUser,
  processMidiNotes,
  renderPreviewWav,
  saveProject,
} from "./api";
import { colorForInstrument, StudioAudioEngine } from "./audioEngine";
import { AiStudioPanel } from "./components/AiStudioPanel";
import { AdminConsolePanel } from "./components/AdminConsolePanel";
import { ApiPlaygroundPanel } from "./components/ApiPlaygroundPanel";
import { AuthScreen } from "./components/AuthScreen";
import { BillingModal } from "./components/BillingModal";
import { ExportAndProjectsPanel } from "./components/ExportAndProjectsModal";
import { PianoRollEditor, type RollTool } from "./components/PianoRollEditor";
import { SunoStudioPanel } from "./components/SunoStudioPanel";
import { TranscribeAndStemsPanel } from "./components/TranscribeAndStemsPanel";
import { VideoStudioPanel } from "./components/VideoStudioPanel";
import { VirtualKeyboardAndVisualizer } from "./components/VirtualKeyboardAndVisualizer";
import { getSavedLang, LANGUAGES, saveLang, tr, type LangCode } from "./i18n";
import {
  DEFAULT_EFFECTS,
  type BeatGrid,
  type CatalogData,
  type EffectsConfig,
  type ProjectFull,
  type RollNote,
  type SubscriptionPlan,
  type TrackConfig,
  type UserProfile,
} from "./types";
import {
  AudioWaveform,
  Coins,
  Crown,
  Download,
  Eraser,
  Film,
  FolderKanban,
  Globe,
  LogOut,
  MousePointer,
  Music,
  Music4,
  Pause,
  Pencil,
  Play,
  Plus,
  Redo2,
  Repeat,
  Save,
  Shield,
  Sliders,
  Sparkles,
  Square,
  Terminal,
  Undo2,
  Volume2,
} from "lucide-react";

type StudioTab = "daw" | "suno" | "video" | "ai" | "transcribe" | "api" | "export" | "admin";

const STARTER_NOTES: RollNote[] = [
  { id: "s1", pitch: 60, start: 0, end: 0.48, instrument: "electric_piano", velocity: 92 },
  { id: "s2", pitch: 64, start: 0, end: 0.48, instrument: "electric_piano", velocity: 88 },
  { id: "s3", pitch: 67, start: 0, end: 0.48, instrument: "electric_piano", velocity: 88 },
  { id: "s4", pitch: 62, start: 1.0, end: 1.48, instrument: "electric_piano", velocity: 90 },
  { id: "s5", pitch: 65, start: 1.0, end: 1.48, instrument: "electric_piano", velocity: 86 },
  { id: "s6", pitch: 69, start: 1.0, end: 1.48, instrument: "electric_piano", velocity: 86 },
  { id: "s7", pitch: 36, start: 0, end: 0.12, instrument: "drums", velocity: 105 },
  { id: "s8", pitch: 38, start: 0.5, end: 0.62, instrument: "drums", velocity: 95 },
  { id: "s9", pitch: 36, start: 1.0, end: 1.12, instrument: "drums", velocity: 105 },
  { id: "s10", pitch: 38, start: 1.5, end: 1.62, instrument: "drums", velocity: 95 },
  { id: "s11", pitch: 36, start: 0, end: 0.9, instrument: "electric_bass", velocity: 94 },
  { id: "s12", pitch: 38, start: 1.0, end: 1.9, instrument: "electric_bass", velocity: 92 },
];

const MASTERING_PRESETS: Record<string, { label: string; fx: Partial<EffectsConfig> }> = {
  clean: {
    label: "Studio Clean",
    fx: { eq_low_db: 0, eq_high_db: 1, reverb_mix: 0.12, delay_mix: 0.04, stereo_width: 1.05, compression: 0.25 },
  },
  warm: {
    label: "Warm Analog",
    fx: { eq_low_db: 2.5, eq_high_db: -1, reverb_mix: 0.22, delay_mix: 0.08, stereo_width: 1.15, compression: 0.4 },
  },
  punch: {
    label: "Club Punch",
    fx: { eq_low_db: 3.5, eq_high_db: 2.5, reverb_mix: 0.1, delay_mix: 0.05, stereo_width: 1.25, compression: 0.6 },
  },
  lofi: {
    label: "Lo-Fi Tape",
    fx: { eq_low_db: 2, eq_high_db: -4, reverb_mix: 0.3, delay_mix: 0.15, stereo_width: 0.9, compression: 0.45 },
  },
};

export function App() {
  const audioRef = useRef<StudioAudioEngine | null>(null);
  if (!audioRef.current) audioRef.current = new StudioAudioEngine();
  const audio = audioRef.current;

  const [booting, setBooting] = useState(true);
  const [lang, setLang] = useState<LangCode>(getSavedLang);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [plan, setPlan] = useState<SubscriptionPlan | null>(null);
  const [catalog, setCatalog] = useState<CatalogData | null>(null);

  const changeLanguage = (next: LangCode) => {
    setLang(next);
    saveLang(next);
  };

  const [tab, setTab] = useState<StudioTab>("daw");
  const [billingOpen, setBillingOpen] = useState(false);

  // Project state
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectName, setProjectName] = useState("Demo Groove");
  const [nameCheckHint, setNameCheckHint] = useState<{ resolved: string; adjusted: boolean } | null>(null);
  const [bpm, setBpm] = useState(120);
  const [beatsPerBar, setBeatsPerBar] = useState(4);
  const [musicalKey, setMusicalKey] = useState("C");
  const [scaleType, setScaleType] = useState("major");
  const [beatGrid, setBeatGrid] = useState<BeatGrid | null>(null);
  const [notes, setNotes] = useState<RollNote[]>(STARTER_NOTES);
  const [undoStack, setUndoStack] = useState<RollNote[][]>([]);
  const [redoStack, setRedoStack] = useState<RollNote[][]>([]);
  const [tracks, setTracks] = useState<TrackConfig[]>([
    { instrument: "electric_piano", volume: 0.9, pan: -0.1, muted: false, solo: false },
    { instrument: "electric_bass", volume: 0.95, pan: 0, muted: false, solo: false },
    { instrument: "drums", volume: 1.0, pan: 0, muted: false, solo: false },
  ]);
  const [activeInstrument, setActiveInstrument] = useState("electric_piano");
  const [newTrackInst, setNewTrackInst] = useState("synth_lead");
  const [effects, setEffects] = useState<EffectsConfig>(DEFAULT_EFFECTS);

  // DAW UI state
  const [tool, setTool] = useState<RollTool>("pencil");
  const [snapSteps, setSnapSteps] = useState(4);
  const [swing, setSwing] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopEnabled, setLoopEnabled] = useState(true);
  const [metronome, setMetronome] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [isRecordingMidi, setIsRecordingMidi] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [masterPreviewUrl, setMasterPreviewUrl] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3800);
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        // Wait until Firebase restores its persisted session before calling the API.
        await firebaseAuth.authStateReady();
        const [cat, meRes] = await Promise.all([
          fetchCatalog(),
          fetchMe().catch(() => null),
        ]);
        if (!active) return;
        setCatalog(cat);
        if (meRes) {
          setUser(meRes.user);
          setPlan(meRes.plan);
        }
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => { active = false; };
  }, []);

  const durationSec = Math.max(8, notes.reduce((m, n) => Math.max(m, n.end), 8));

  // Sync audio engine
  useEffect(() => {
    audio.updateData(notes, tracks);
    audio.applyEffects(effects);
    audio.setTransportConfig({
      bpm,
      beatsPerBar,
      loopEnabled,
      loopEndSec: Math.ceil(durationSec),
      metronomeEnabled: metronome,
    });
  }, [audio, notes, tracks, effects, bpm, beatsPerBar, loopEnabled, durationSec, metronome]);

  // Animation frame playhead update
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      setIsPlaying(audio.isPlaying);
      setPlayheadSec(audio.currentTime);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [audio]);

  const updateNotesWithHistory = (next: RollNote[]) => {
    setUndoStack((s) => [...s.slice(-29), notes]);
    setRedoStack([]);
    setNotes(next);
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r, notes]);
    setNotes(prev);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((s) => [...s, notes]);
    setNotes(next);
  };

  const ensureTrackExists = (inst: string) => {
    setTracks((prev) =>
      prev.some((t) => t.instrument === inst)
        ? prev
        : [...prev, { instrument: inst, volume: 0.9, pan: 0, muted: false, solo: false }],
    );
  };

  const handleTriggerLiveNote = (inst: string, pitch: number) => {
    if (!isRecordingMidi) return;
    ensureTrackExists(inst);
    const t = audio.isPlaying ? audio.currentTime : playheadSec;
    const beatSec = 60 / Math.max(20, bpm);
    const step = beatSec / snapSteps;
    const snapped = Math.round(t / step) * step;
    const recNote: RollNote = {
      id: `rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      pitch,
      start: Number(snapped.toFixed(4)),
      end: Number((snapped + step).toFixed(4)),
      instrument: inst,
      velocity: 100,
    };
    updateNotesWithHistory([...notes, recNote]);
  };

  const handleCheckName = async (val: string) => {
    setProjectName(val);
    if (!val.trim()) {
      setNameCheckHint(null);
      return;
    }
    try {
      const res = await checkProjectName(val, projectId);
      setNameCheckHint({ resolved: res.resolved, adjusted: res.adjusted });
    } catch {
      setNameCheckHint(null);
    }
  };

  const handleSaveProject = async () => {
    setSaving(true);
    try {
      const res = await saveProject({
        project_id: projectId,
        name: projectName,
        bpm,
        beats_per_bar: beatsPerBar,
        musical_key: musicalKey,
        scale_type: scaleType,
        duration_s: durationSec,
        notes,
        tracks,
        beat_grid: beatGrid,
        effects,
      });
      setProjectId(res.project.id);
      setProjectName(res.project.name);
      setNameCheckHint(null);
      showToast(`Đã lưu dự án "${res.project.name}"`);
    } catch (err) {
      showToast(`Lỗi lưu: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const loadFullProject = (proj: ProjectFull) => {
    audio.stop();
    setProjectId(proj.id);
    setProjectName(proj.name);
    setBpm(proj.bpm);
    setBeatsPerBar(proj.beats_per_bar);
    setMusicalKey(proj.musical_key);
    setScaleType(proj.scale_type);
    setBeatGrid(proj.beat_grid);
    setEffects({ ...DEFAULT_EFFECTS, ...(proj.effects || {}) });
    const loadedNotes: RollNote[] = (proj.notes || []).map((n, idx) => ({
      ...n,
      id: n.id || `p_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      velocity: n.velocity ?? 95,
    }));
    setNotes(loadedNotes);
    setUndoStack([]);
    setRedoStack([]);
    if (proj.tracks?.length) {
      setTracks(proj.tracks);
      setActiveInstrument(proj.tracks[0].instrument);
    } else {
      const insts = Array.from(new Set(loadedNotes.map((n) => n.instrument)));
      const tList = (insts.length ? insts : ["acoustic_piano"]).map((instrument) => ({
        instrument,
        volume: 0.9,
        pan: 0,
        muted: false,
        solo: false,
      }));
      setTracks(tList);
      setActiveInstrument(tList[0].instrument);
    }
    setTab("daw");
    showToast(`Đã mở dự án "${proj.name}"`);
  };

  const handleMidiOp = async (
    op: "quantize" | "humanize" | "transpose" | "snap_scale",
    semitones = 0,
  ) => {
    try {
      const res = await processMidiNotes({
        notes,
        operation: op,
        bpm,
        beats_per_bar: beatsPerBar,
        subdivision: snapSteps,
        strength: 1.0,
        swing,
        semitones,
        musical_key: musicalKey,
        scale_type: scaleType,
      });
      updateNotesWithHistory(
        res.notes.map((n, i) => ({
          ...n,
          id: n.id || `op_${i}_${Date.now()}`,
        })),
      );
      showToast(`Đã xử lý MIDI (${op})`);
    } catch (err) {
      showToast(`Lỗi xử lý MIDI: ${(err as Error).message}`);
    }
  };

  const handleRenderMasterPreview = async () => {
    try {
      const trackSettings: Record<string, TrackConfig> = {};
      for (const t of tracks) trackSettings[t.instrument] = t;
      const res = await renderPreviewWav({
        title: projectName,
        bpm,
        beats_per_bar: beatsPerBar,
        notes,
        track_settings: trackSettings,
        effects,
      });
      const bin = Uint8Array.from(atob(res.audio_wav_b64), (c) => c.charCodeAt(0));
      const blob = new Blob([bin], { type: "audio/wav" });
      if (masterPreviewUrl) URL.revokeObjectURL(masterPreviewUrl);
      setMasterPreviewUrl(URL.createObjectURL(blob));
      showToast(`Master Preview: ${res.metrics.lufs_est} LUFS | Peak ${res.metrics.peak_db} dB`);
    } catch (err) {
      showToast(`Lỗi render preview: ${(err as Error).message}`);
    }
  };

  const setUserBalance = (bal: number) => {
    setUser((u) => (u ? { ...u, tokens_balance: bal } : u));
  };

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-[#aaacb9]">
        Đang khởi động MuScriptor Studio Pro...
      </div>
    );
  }

  if (!user || !plan || !catalog) {
    return (
      <AuthScreen
        lang={lang}
        onChangeLang={changeLanguage}
        onSuccess={(u, p) => {
          setUser(u);
          setPlan(p);
        }}
      />
    );
  }

  const allInstrumentNames = Array.from(
    new Set([...tracks.map((t) => t.instrument), ...notes.map((n) => n.instrument)]),
  );

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#0b0c10]/90 backdrop-blur-md px-4 py-2.5">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img src="/muscriptor-mark-v4.svg" alt="AuraSonic" className="w-8 h-8" />
            <div>
              <div className="text-sm font-bold leading-none">{tr(lang, "brand")}</div>
              <div className="text-[10px] text-[#8e92a4] mt-0.5">{tr(lang, "ownerBadge")}</div>
            </div>

            {/* Project Name + Collision-Free Checker (Slug + Base36) */}
            <div className="hidden md:flex items-center gap-2 ml-3 pl-3 border-l border-white/10">
              <input
                type="text"
                value={projectName}
                onChange={(e) => void handleCheckName(e.target.value)}
                className="w-40 rounded-lg bg-[#121319] border border-white/15 px-2.5 py-1 text-xs font-semibold text-white outline-none focus:border-[#ff5b7a]"
                placeholder="Project name..."
              />
              {nameCheckHint?.adjusted && (
                <span className="text-[10px] px-2 py-0.5 rounded bg-[#f5b942]/15 text-[#f5b942] font-mono">
                  → {nameCheckHint.resolved}
                </span>
              )}
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveProject()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold"
              >
                <Save className="w-3.5 h-3.5 text-[#4ad295]" />
                {saving ? tr(lang, "saving") : tr(lang, "saveProject")}
              </button>
            </div>
          </div>

          {/* Nav Tabs */}
          <nav className="flex items-center gap-1 bg-[#121319] p-1 rounded-xl border border-white/10 overflow-x-auto">
            {[
              { id: "daw", label: tr(lang, "tabDaw"), icon: Music },
              { id: "suno", label: tr(lang, "tabSuno"), icon: Music4 },
              { id: "video", label: tr(lang, "tabVideo"), icon: Film },
              { id: "ai", label: tr(lang, "tabAi"), icon: Sparkles },
              { id: "transcribe", label: tr(lang, "tabTranscribe"), icon: AudioWaveform },
              { id: "api", label: tr(lang, "tabApi"), icon: Terminal },
              { id: "export", label: tr(lang, "tabExport"), icon: FolderKanban },
              ...(user.is_admin ? [{ id: "admin", label: tr(lang, "tabAdmin"), icon: Shield }] : []),
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as StudioTab)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition whitespace-nowrap ${
                  tab === item.id
                    ? "bg-[#ff5b7a] text-white"
                    : "text-[#aaacb9] hover:text-white"
                }`}
              >
                <item.icon className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">{item.label}</span>
              </button>
            ))}
          </nav>

          {/* Language + Wallet + User */}
          <div className="flex items-center gap-2">
            <div className="inline-flex items-center gap-1 rounded-lg bg-[#121319] border border-white/15 px-2 py-1 text-xs">
              <Globe className="w-3.5 h-3.5 text-[#38bdf8]" />
              <select
                value={lang}
                onChange={(e) => changeLanguage(e.target.value as LangCode)}
                className="bg-transparent text-xs outline-none cursor-pointer"
                aria-label="Language"
              >
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code} className="bg-[#121319]">
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => setBillingOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#181922] border border-white/15 hover:border-[#ff5b7a]/50 px-2.5 py-1.5 text-xs transition"
            >
              <Coins className="w-3.5 h-3.5 text-[#f5b942]" />
              <span className="font-mono font-bold text-white">
                {user.unlimited_tokens ? "∞ FREE" : user.tokens_balance.toLocaleString()}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-[#ff5b7a]/20 text-[#ff9aac] text-[10px] font-bold">
                {user.is_admin ? "ADMIN" : plan.name}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setBillingOpen(true)}
              className="hidden sm:inline-flex items-center gap-1 text-xs text-[#aaacb9] hover:text-white"
              title="Account & Plan"
            >
              <Crown className="w-3.5 h-3.5 text-[#4ad295]" />
              <span>{user.username}</span>
            </button>

            <button
              type="button"
              title="Logout"
              onClick={() => {
                void logoutUser().then(() => {
                  setUser(null);
                  setPlan(null);
                });
              }}
              className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-[#aaacb9] hover:text-white"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 rounded-xl bg-[#181922] border border-[#4ad295]/50 px-4 py-2.5 text-xs font-medium text-white shadow-2xl">
          {toast}
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto p-4 space-y-4">
        {tab === "daw" && (
          <>
            {/* Transport & MIDI Toolbar */}
            <div className="studio-card p-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => (audio.isPlaying ? audio.pause() : audio.play())}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#ff5b7a] text-white text-xs font-bold"
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {isPlaying ? "Tạm dừng" : "Phát nhạc"}
                </button>
                <button
                  type="button"
                  onClick={() => audio.stop()}
                  className="p-2 rounded-lg bg-white/10 hover:bg-white/20"
                  title="Dừng & về đầu"
                >
                  <Square className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setLoopEnabled((l) => !l)}
                  className={`p-2 rounded-lg border text-xs ${
                    loopEnabled
                      ? "bg-[#4ad295]/15 border-[#4ad295]/40 text-[#4ad295]"
                      : "bg-white/5 border-transparent text-[#aaacb9]"
                  }`}
                  title="Lặp lại (Loop)"
                >
                  <Repeat className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setMetronome((m) => !m)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border ${
                    metronome
                      ? "bg-[#f5b942]/15 border-[#f5b942]/40 text-[#f5b942]"
                      : "bg-white/5 border-transparent text-[#aaacb9]"
                  }`}
                >
                  Metronome
                </button>

                <span className="font-mono text-xs px-2.5 py-1 rounded bg-[#0b0c10] border border-white/10 text-white">
                  {playheadSec.toFixed(2)}s / {durationSec.toFixed(1)}s
                </span>

                <div className="flex items-center gap-1.5 text-xs ml-2">
                  <span className="text-[#8e92a4]">BPM</span>
                  <input
                    type="number"
                    min={40}
                    max={240}
                    value={bpm}
                    onChange={(e) => setBpm(Number(e.target.value) || 120)}
                    className="w-16 rounded bg-[#0b0c10] border border-white/15 px-2 py-1 font-mono text-xs"
                  />
                  <select
                    value={beatsPerBar}
                    onChange={(e) => setBeatsPerBar(Number(e.target.value))}
                    className="rounded bg-[#0b0c10] border border-white/15 px-2 py-1 font-mono text-xs"
                  >
                    {[2, 3, 4, 5, 6].map((b) => (
                      <option key={b} value={b}>{b}/4</option>
                    ))}
                  </select>
                  <select
                    value={musicalKey}
                    onChange={(e) => setMusicalKey(e.target.value)}
                    className="rounded bg-[#0b0c10] border border-white/15 px-2 py-1 text-xs"
                  >
                    {["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"].map((k) => (
                      <option key={k} value={k}>{k}</option>
                    ))}
                  </select>
                  <select
                    value={scaleType}
                    onChange={(e) => setScaleType(e.target.value)}
                    className="rounded bg-[#0b0c10] border border-white/15 px-2 py-1 text-xs"
                  >
                    {catalog.scales.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Roll Tools + Algorithmic MIDI Ops */}
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {[
                  { id: "pencil", label: "Vẽ nốt", icon: Pencil },
                  { id: "select", label: "Chọn/Kéo", icon: MousePointer },
                  { id: "eraser", label: "Xóa", icon: Eraser },
                ].map((tl) => (
                  <button
                    key={tl.id}
                    type="button"
                    onClick={() => setTool(tl.id as RollTool)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border ${
                      tool === tl.id
                        ? "bg-white/15 border-white/30 text-white"
                        : "bg-white/5 border-transparent text-[#aaacb9]"
                    }`}
                  >
                    <tl.icon className="w-3.5 h-3.5" />
                    {tl.label}
                  </button>
                ))}

                <select
                  value={snapSteps}
                  onChange={(e) => setSnapSteps(Number(e.target.value))}
                  className="rounded-lg bg-[#0b0c10] border border-white/15 px-2 py-1.5 text-xs font-mono"
                  title="Lưới Snap"
                >
                  <option value={1}>Grid 1/4</option>
                  <option value={2}>Grid 1/8</option>
                  <option value={4}>Grid 1/16</option>
                  <option value={8}>Grid 1/32</option>
                </select>

                <button type="button" onClick={handleUndo} disabled={!undoStack.length} className="p-1.5 rounded-lg bg-white/5 hover:bg-white/15 disabled:opacity-30" title="Undo">
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
                <button type="button" onClick={handleRedo} disabled={!redoStack.length} className="p-1.5 rounded-lg bg-white/5 hover:bg-white/15 disabled:opacity-30" title="Redo">
                  <Redo2 className="w-3.5 h-3.5" />
                </button>

                <div className="h-5 w-px bg-white/10 mx-1" />

                <button
                  type="button"
                  onClick={() => void handleMidiOp("quantize")}
                  className="px-2.5 py-1.5 rounded-lg bg-[#4ad295]/15 text-[#4ad295] hover:bg-[#4ad295]/25 font-semibold"
                >
                  Quantize
                </button>
                <button
                  type="button"
                  onClick={() => void handleMidiOp("humanize")}
                  className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15"
                >
                  Humanize
                </button>
                <button
                  type="button"
                  onClick={() => void handleMidiOp("snap_scale")}
                  className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15"
                >
                  Snap Scale
                </button>
                <button
                  type="button"
                  onClick={() => void handleMidiOp("transpose", 1)}
                  className="px-2 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 font-mono"
                >
                  +1st
                </button>
                <button
                  type="button"
                  onClick={() => void handleMidiOp("transpose", -1)}
                  className="px-2 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 font-mono"
                >
                  -1st
                </button>
                <button
                  type="button"
                  onClick={() => setTab("export")}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-gradient-to-r from-[#ff5b7a] to-[#ff8a5c] text-white font-bold"
                >
                  <Download className="w-3.5 h-3.5" /> Xuất File
                </button>
              </div>
            </div>

            {/* Center Workspace: Mixer + Piano Roll + Mastering */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Left Mixer Tracks */}
              <div className="lg:col-span-3 studio-card p-3.5 flex flex-col justify-between space-y-3">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#aaacb9]">
                      Mixer &amp; Nhạc cụ ({tracks.length})
                    </span>
                    <span className="text-[11px] font-mono text-[#8e92a4]">{notes.length} nốt</span>
                  </div>

                  {/* Add Track */}
                  <div className="flex gap-1.5">
                    <select
                      value={newTrackInst}
                      onChange={(e) => setNewTrackInst(e.target.value)}
                      className="flex-1 rounded-lg bg-[#0b0c10] border border-white/15 px-2 py-1.5 text-xs"
                    >
                      {catalog.instruments.map((inst) => (
                        <option key={inst} value={inst}>
                          {catalog.instrument_labels[inst] ?? inst}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        ensureTrackExists(newTrackInst);
                        setActiveInstrument(newTrackInst);
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-[#ff5b7a] text-white text-xs font-bold inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" /> Thêm
                    </button>
                  </div>

                  {/* Track list */}
                  <div className="space-y-2 max-h-[270px] overflow-y-auto pr-1">
                    {tracks.map((tr) => {
                      const active = activeInstrument === tr.instrument;
                      const color = colorForInstrument(tr.instrument, allInstrumentNames);
                      return (
                        <div
                          key={tr.instrument}
                          onClick={() => setActiveInstrument(tr.instrument)}
                          className={`rounded-xl border p-2.5 cursor-pointer transition ${
                            active
                              ? "bg-white/10 border-white/30"
                              : "bg-[#0b0c10] border-white/10 hover:border-white/20"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0"
                                style={{ backgroundColor: color }}
                              />
                              <span className="text-xs font-semibold truncate">
                                {catalog.instrument_labels[tr.instrument] ?? tr.instrument}
                              </span>
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setTracks((list) =>
                                    list.map((x) =>
                                      x.instrument === tr.instrument ? { ...x, muted: !x.muted } : x,
                                    ),
                                  );
                                }}
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  tr.muted ? "bg-[#ff5b7a] text-white" : "bg-white/10 text-[#aaacb9]"
                                }`}
                              >
                                M
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setTracks((list) =>
                                    list.map((x) =>
                                      x.instrument === tr.instrument ? { ...x, solo: !x.solo } : x,
                                    ),
                                  );
                                }}
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  tr.solo ? "bg-[#f5b942] text-[#0b0c10]" : "bg-white/10 text-[#aaacb9]"
                                }`}
                              >
                                S
                              </button>
                            </div>
                          </div>

                          <div className="mt-2 grid grid-cols-2 gap-2 items-center text-[10px] text-[#8e92a4]">
                            <label className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                              <Volume2 className="w-3 h-3" />
                              <input
                                type="range"
                                min={0}
                                max={1.4}
                                step={0.05}
                                value={tr.volume}
                                onChange={(e) => {
                                  const v = Number(e.target.value);
                                  setTracks((list) =>
                                    list.map((x) =>
                                      x.instrument === tr.instrument ? { ...x, volume: v } : x,
                                    ),
                                  );
                                }}
                                className="w-full accent-[#4ad295]"
                              />
                            </label>
                            <label className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                              <span>Pan</span>
                              <input
                                type="range"
                                min={-1}
                                max={1}
                                step={0.1}
                                value={tr.pan}
                                onChange={(e) => {
                                  const p = Number(e.target.value);
                                  setTracks((list) =>
                                    list.map((x) =>
                                      x.instrument === tr.instrument ? { ...x, pan: p } : x,
                                    ),
                                  );
                                }}
                                className="w-full accent-[#38bdf8]"
                              />
                            </label>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Quick Mastering Chain */}
                <div className="pt-3 border-t border-white/10 space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold text-[#aaacb9]">
                    <span className="inline-flex items-center gap-1">
                      <Sliders className="w-3.5 h-3.5 text-[#38bdf8]" /> Mastering Rack
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleRenderMasterPreview()}
                      className="text-[11px] text-[#38bdf8] hover:underline"
                    >
                      Nghe thử Master
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {Object.entries(MASTERING_PRESETS).map(([k, p]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setEffects((e) => ({ ...e, ...p.fx }))}
                        className="px-2 py-1 rounded bg-[#0b0c10] border border-white/10 hover:border-[#38bdf8] text-[10px] text-[#d5d7e2]"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[10px] text-[#8e92a4]">
                    <label>
                      Swing: {Math.round(swing * 100)}%
                      <input type="range" min={0} max={0.45} step={0.05} value={swing} onChange={(e) => setSwing(Number(e.target.value))} className="w-full accent-[#ff5b7a]" />
                    </label>
                    <label>
                      Reverb: {Math.round(effects.reverb_mix * 100)}%
                      <input type="range" min={0} max={0.6} step={0.05} value={effects.reverb_mix} onChange={(e) => setEffects((fx) => ({ ...fx, reverb_mix: Number(e.target.value) }))} className="w-full accent-[#38bdf8]" />
                    </label>
                  </div>
                  {masterPreviewUrl && (
                    <audio controls src={masterPreviewUrl} className="w-full h-8 mt-1" />
                  )}
                </div>
              </div>

              {/* Center Piano Roll Canvas */}
              <div className="lg:col-span-9 studio-card p-3.5">
                <PianoRollEditor
                  notes={notes}
                  onChangeNotes={updateNotesWithHistory}
                  activeInstrument={activeInstrument}
                  allInstruments={allInstrumentNames}
                  bpm={bpm}
                  beatsPerBar={beatsPerBar}
                  durationSec={durationSec}
                  playheadSec={playheadSec}
                  onSeek={(s) => audio.seek(s)}
                  tool={tool}
                  snapStepsPerBeat={snapSteps}
                  audio={audio}
                />
              </div>
            </div>

            {/* Bottom Virtual Keyboard, Drum Pad & Spectrum Analyzer */}
            <VirtualKeyboardAndVisualizer
              audio={audio}
              activeInstrument={activeInstrument}
              isRecordingMidi={isRecordingMidi}
              onToggleRecordMidi={() => setIsRecordingMidi((r) => !r)}
              onTriggerNote={handleTriggerLiveNote}
            />
          </>
        )}

        {tab === "suno" && (
          <SunoStudioPanel
            lang={lang}
            isAdminFree={Boolean(user.unlimited_tokens || user.is_admin)}
            audio={audio}
            pianoRollTitle={projectName}
            pianoRollBpm={bpm}
            pianoRollKey={musicalKey}
            pianoRollScale={scaleType}
            pianoRollNotes={notes}
            onOpenProjectInDaw={loadFullProject}
            onBalanceUpdate={setUserBalance}
          />
        )}

        {tab === "video" && (
          <VideoStudioPanel
            lang={lang}
            isAdminFree={Boolean(user.unlimited_tokens || user.is_admin)}
            audio={audio}
            projectTitle={projectName}
            bpm={bpm}
            onBalanceUpdate={setUserBalance}
          />
        )}

        {tab === "ai" && (
          <AiStudioPanel
            catalog={catalog}
            currentNotes={notes}
            bpm={bpm}
            musicalKey={musicalKey}
            scaleType={scaleType}
            onProjectCreated={(proj, bal) => {
              if (typeof bal === "number") setUserBalance(bal);
              loadFullProject(proj);
            }}
            onApplyMix={(mix, bal) => {
              if (typeof bal === "number") setUserBalance(bal);
              if (Object.keys(mix).length > 0) {
                setTracks((prev) =>
                  prev.map((t) =>
                    mix[t.instrument]
                      ? { ...t, volume: mix[t.instrument].volume, pan: mix[t.instrument].pan }
                      : t,
                  ),
                );
                showToast("Đã áp dụng cấu hình Auto-Mix từ AI Copilot!");
              }
            }}
          />
        )}

        {tab === "transcribe" && (
          <TranscribeAndStemsPanel
            catalog={catalog}
            onBalanceUpdate={setUserBalance}
            onTranscriptionDone={(res) => {
              audio.stop();
              setProjectId(null);
              setProjectName(res.filename || "Transcribed Track");
              setBpm(res.bpm);
              setBeatsPerBar(res.beatsPerBar);
              setBeatGrid(res.beatGrid);
              setNotes(res.notes);
              const insts = Array.from(new Set(res.notes.map((n) => n.instrument)));
              const tList = (insts.length ? insts : ["acoustic_piano"]).map((instrument) => ({
                instrument,
                volume: 0.9,
                pan: 0,
                muted: false,
                solo: false,
              }));
              setTracks(tList);
              setActiveInstrument(tList[0].instrument);
              setTab("daw");
              showToast(`Đã chuyển xong ${res.notes.length} nốt nhạc sang Piano Roll!`);
            }}
          />
        )}

        {tab === "api" && (
          <ApiPlaygroundPanel onBalanceUpdate={setUserBalance} />
        )}

        {tab === "export" && (
          <ExportAndProjectsPanel
            currentProjectId={projectId}
            projectTitle={projectName}
            bpm={bpm}
            beatsPerBar={beatsPerBar}
            musicalKey={musicalKey}
            scaleType={scaleType}
            notes={notes}
            tracks={tracks}
            effects={effects}
            plan={plan}
            onLoadProject={loadFullProject}
            onBalanceUpdate={setUserBalance}
          />
        )}

        {tab === "admin" && user.is_admin && <AdminConsolePanel />}
      </main>

      <BillingModal
        open={billingOpen}
        onClose={() => setBillingOpen(false)}
        user={user}
        plan={plan}
        catalog={catalog}
        onUserUpdated={(u, p) => {
          setUser(u);
          if (p) setPlan(p);
        }}
      />
    </div>
  );
}

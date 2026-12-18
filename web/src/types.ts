export interface RollNote {
  id: string;
  pitch: number;
  start: number;
  end: number;
  instrument: string;
  velocity: number;
}

export interface TrackConfig {
  instrument: string;
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
}

export interface BeatGrid {
  bpm: number;
  beats_per_bar: number | null;
  first_downbeat: number;
  onset_delay: number;
  beat_subdivision?: number | null;
  steady?: boolean;
  beats?: number[] | null;
}

export interface EffectsConfig {
  eq_low_db: number;
  eq_high_db: number;
  reverb_mix: number;
  delay_mix: number;
  delay_ms: number;
  stereo_width: number;
  compression: number;
  fade_in_s: number;
  fade_out_s: number;
  normalize: boolean;
}

export const DEFAULT_EFFECTS: EffectsConfig = {
  eq_low_db: 0,
  eq_high_db: 0,
  reverb_mix: 0.14,
  delay_mix: 0.05,
  delay_ms: 260,
  stereo_width: 1.0,
  compression: 0.25,
  fade_in_s: 0,
  fade_out_s: 0.2,
  normalize: true,
};

export interface UserProfile {
  id: string;
  username: string;
  email: string;
  display_name: string;
  plan_id: "free" | "creator" | "studio";
  tokens_balance: number;
  tokens_monthly_quota: number;
  is_admin?: boolean;
  unlimited_tokens?: boolean;
  subscription_status: string;
  subscription_expires_at: string | null;
  created_at: string;
}

export interface SunoSong {
  id: string;
  project_id: string | null;
  title: string;
  style: string;
  lyrics: string;
  vocal_gender: string;
  model_version: string;
  bpm: number;
  musical_key: string;
  duration_s: number;
  audio_b64: string;
  cover_svg: string;
  metadata?: {
    timestamps?: { section: string; text: string; start: number; end: number }[];
    instruments?: string[];
    audio_format?: "wav" | "mp3";
    provider?: string;
  };
  created_at: string;
}

export interface PersonaItem {
  id: string;
  name: string;
  style: string;
  vocal_gender: string;
  bpm: number;
  musical_key: string;
  instruments: string[];
  description: string;
}

export interface ApiKeyItem {
  id: string;
  name: string;
  key_prefix: string;
  raw_key?: string;
  last_used_at: string | null;
  created_at: string;
}

export interface ApiJobItem {
  id: string;
  endpoint: string;
  status: string;
  latency_ms: number;
  tokens_cost: number;
  created_at: string;
  response: Record<string, unknown>;
}

export interface SubscriptionPlan {
  id: string;
  name: string;
  tagline: string;
  price_vnd: number;
  monthly_tokens: number;
  max_audio_seconds: number;
  max_projects: number;
  allowed_models: string[];
  allowed_formats: string[];
  features: string[];
  badge_color: string;
}

export interface TokenPack {
  id: string;
  name: string;
  tokens: number;
  price_vnd: number;
  bonus_label: string;
}

export interface TokenTransaction {
  id: string;
  action_type: string;
  description: string;
  workload: Record<string, unknown>;
  tokens_delta: number;
  balance_before: number;
  balance_after: number;
  project_id: string | null;
  created_at: string;
}

export interface WorkloadEstimate {
  action: string;
  raw_tokens: number;
  discount_rate: number;
  total_tokens: number;
  current_balance: number;
  sufficient: boolean;
  breakdown: { label: string; tokens: number }[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  slug: string;
  bpm: number;
  beats_per_bar: number;
  musical_key: string;
  scale_type: string;
  duration_s: number;
  note_count: number;
  track_count: number;
  ai_prompt: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectFull extends Omit<ProjectSummary, "note_count" | "track_count"> {
  notes: RollNote[];
  tracks: TrackConfig[];
  beat_grid: BeatGrid | null;
  effects: EffectsConfig;
}

export interface ExportHistoryItem {
  id: string;
  project_id: string | null;
  filename: string;
  format: string;
  file_size: number;
  tokens_cost: number;
  created_at: string;
}

export interface CatalogData {
  instruments: string[];
  instrument_labels: Record<string, string>;
  scales: string[];
  genres: string[];
  plans: SubscriptionPlan[];
  token_packs: TokenPack[];
}

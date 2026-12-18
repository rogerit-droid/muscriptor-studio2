import { firebaseAuth } from "./lib/firebase";
import type {
  CatalogData,
  EffectsConfig,
  ExportHistoryItem,
  ProjectFull,
  ProjectSummary,
  RollNote,
  SubscriptionPlan,
  TokenTransaction,
  TrackConfig,
  UserProfile,
  WorkloadEstimate,
} from "./types";

const TOKEN_STORAGE_KEY = "muscriptor_studio_token";

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

async function parseError(resp: Response): Promise<Error> {
  const text = await resp.text();
  try {
    const data = JSON.parse(text);
    const detail = data.detail;
    if (typeof detail === "string") return new Error(detail);
    if (detail && typeof detail === "object" && detail.message) {
      const err = new Error(detail.message) as Error & { payload?: unknown };
      err.payload = detail;
      return err;
    }
    return new Error(JSON.stringify(detail ?? data));
  } catch {
    return new Error(text || `HTTP ${resp.status}`);
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  const firebaseUser = firebaseAuth.currentUser;
  const token = firebaseUser ? await firebaseUser.getIdToken() : getStoredToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (
    options.body &&
    !(options.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }
  const resp = await fetch(path, { ...options, headers, credentials: "include" });
  if (!resp.ok) throw await parseError(resp);
  return (await resp.json()) as T;
}

export async function fetchCatalog(): Promise<CatalogData> {
  return apiFetch<CatalogData>("/api/catalog");
}

export async function checkUsername(desired_name: string) {
  return apiFetch<{
    available: boolean;
    recommended: string;
    suggestions: string[];
  }>("/api/auth/check-username", {
    method: "POST",
    body: JSON.stringify({ desired_name }),
  });
}

export async function registerUser(payload: {
  username: string;
  email: string;
  password: string;
  display_name?: string;
}) {
  const res = await apiFetch<{
    token: string;
    user: UserProfile;
    plan: SubscriptionPlan;
  }>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  setStoredToken(res.token);
  return res;
}

export async function loginUser(identifier: string, password: string) {
  const res = await apiFetch<{
    token: string;
    user: UserProfile;
    plan: SubscriptionPlan;
  }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ identifier, password }),
  });
  setStoredToken(res.token);
  return res;
}

export async function logoutUser() {
  const legacyToken = getStoredToken();
  try {
    const headers = new Headers();
    if (legacyToken) headers.set("Authorization", `Bearer ${legacyToken}`);
    await fetch("/api/auth/logout", { method: "POST", headers, credentials: "include" });
  } finally {
    setStoredToken(null);
    const { signOut } = await import("firebase/auth");
    await signOut(firebaseAuth);
  }
}

export async function linkFirebaseAccount(legacyToken: string) {
  const firebaseUser = firebaseAuth.currentUser;
  if (!firebaseUser) throw new Error("Bạn cần đăng nhập Firebase trước khi liên kết.");
  const idToken = await firebaseUser.getIdToken(true);
  const response = await fetch("/api/auth/link-firebase", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${legacyToken}`,
    },
    credentials: "include",
    body: JSON.stringify({ id_token: idToken }),
  });
  if (!response.ok) throw await parseError(response);
  const result = await response.json() as { user: UserProfile; plan: SubscriptionPlan; linked: boolean };
  setStoredToken(null);
  return result;
}

export async function fetchMe() {
  return apiFetch<{ user: UserProfile; plan: SubscriptionPlan }>("/api/auth/me");
}

export async function changePassword(current_password: string, new_password: string) {
  return apiFetch<{ ok: boolean; message: string }>("/api/auth/change-password", {
    method: "POST",
    body: JSON.stringify({ current_password, new_password }),
  });
}

export async function estimateTokens(
  action: string,
  params: Record<string, unknown>,
) {
  return apiFetch<WorkloadEstimate>("/api/tokens/estimate", {
    method: "POST",
    body: JSON.stringify({ action, params }),
  });
}

export async function fetchTokenHistory() {
  return apiFetch<{
    tokens_balance: number;
    tokens_monthly_quota: number;
    plan: SubscriptionPlan;
    transactions: TokenTransaction[];
  }>("/api/tokens/history");
}

export async function subscribePlan(plan_id: string) {
  return apiFetch<{
    user: UserProfile;
    plan: SubscriptionPlan;
    message: string;
  }>("/api/subscriptions/subscribe", {
    method: "POST",
    body: JSON.stringify({ plan_id }),
  });
}

export async function topupTokens(pack_id: string) {
  return apiFetch<{ user: UserProfile; message: string }>(
    "/api/subscriptions/topup",
    {
      method: "POST",
      body: JSON.stringify({ pack_id }),
    },
  );
}

export async function checkProjectName(desired_name: string, exclude_id?: string | null) {
  return apiFetch<{
    desired: string;
    resolved: string;
    slug: string;
    adjusted: boolean;
  }>("/api/projects/check-name", {
    method: "POST",
    body: JSON.stringify({ desired_name, exclude_id: exclude_id ?? null }),
  });
}

export async function listProjects() {
  return apiFetch<{
    projects: ProjectSummary[];
    exports: ExportHistoryItem[];
  }>("/api/projects");
}

export async function loadProject(project_id: string) {
  return apiFetch<{ project: ProjectFull }>(`/api/projects/${project_id}`);
}

export async function saveProject(payload: {
  project_id?: string | null;
  name: string;
  bpm: number;
  beats_per_bar: number;
  musical_key: string;
  scale_type: string;
  duration_s: number;
  notes: RollNote[];
  tracks: TrackConfig[];
  beat_grid?: unknown;
  effects: EffectsConfig;
  ai_prompt?: string;
}) {
  return apiFetch<{ project: ProjectFull }>("/api/projects", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function duplicateProject(project_id: string) {
  return apiFetch<{ project: ProjectFull }>(
    `/api/projects/${project_id}/duplicate`,
    { method: "POST" },
  );
}

export async function deleteProject(project_id: string) {
  return apiFetch<{ ok: boolean }>(`/api/projects/${project_id}`, {
    method: "DELETE",
  });
}

export async function processMidiNotes(payload: {
  notes: RollNote[];
  operation: "quantize" | "humanize" | "transpose" | "snap_scale";
  bpm: number;
  beats_per_bar: number;
  subdivision?: number;
  strength?: number;
  swing?: number;
  fill_gaps?: number;
  trim_leading_bars?: boolean;
  semitones?: number;
  musical_key?: string;
  scale_type?: string;
}) {
  return apiFetch<{ notes: RollNote[] }>("/api/midi/process", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function aiCompose(payload: {
  prompt: string;
  genre?: string;
  bpm?: number;
  musical_key?: string;
  scale_type?: string;
  bars: number;
  beats_per_bar: number;
  instruments?: string[];
  complexity: string;
  use_llm: boolean;
  gemini_api_key?: string;
  project_name?: string;
}) {
  return apiFetch<{
    composition: {
      title: string;
      genre: string;
      bpm: number;
      beats_per_bar: number;
      musical_key: string;
      scale_type: string;
      duration_s: number;
      instruments: string[];
      notes: Omit<RollNote, "id">[];
      explanation: string;
      used_llm: boolean;
    };
    project: ProjectFull;
    token_charge: { tokens_cost: number; balance_after: number };
  }>("/api/ai/compose", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function aiCopilot(payload: {
  notes: RollNote[];
  bpm: number;
  musical_key: string;
  scale_type: string;
  question: string;
  mode?: string;
}) {
  return apiFetch<{
    reply: string;
    metrics: Record<string, unknown>;
    suggested_mix: Record<string, { volume: number; pan: number }>;
    token_charge: { tokens_cost: number; balance_after: number };
  }>("/api/ai/copilot", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function exportFile(payload: {
  project_id?: string | null;
  title: string;
  format: string;
  bpm: number;
  beats_per_bar: number;
  musical_key: string;
  scale_type: string;
  notes: RollNote[];
  track_settings: Record<string, TrackConfig>;
  effects: EffectsConfig;
  quantize?: boolean;
  subdivision?: number;
  strength?: number;
  fill_gaps?: number;
  trim_leading_bars?: boolean;
}): Promise<{
  blob: Blob;
  filename: string;
  tokensCost: number;
  balanceAfter: number | null;
}> {
  const firebaseUser = firebaseAuth.currentUser;
  const token = firebaseUser ? await firebaseUser.getIdToken() : getStoredToken();
  const headers = new Headers({ "Content-Type": "application/json" });
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const resp = await fetch("/api/export", {
    method: "POST",
    headers,
    credentials: "include",
    body: JSON.stringify(payload),
  });
  if (!resp.ok) throw await parseError(resp);
  const blob = await resp.blob();
  const filename =
    resp.headers.get("X-Export-Filename") ||
    `muscriptor-export.${payload.format === "midi" ? "mid" : payload.format}`;
  const tokensCost = Number(resp.headers.get("X-Tokens-Cost") || "0");
  const balHeader = resp.headers.get("X-Tokens-Balance");
  return {
    blob,
    filename,
    tokensCost,
    balanceAfter: balHeader !== null ? Number(balHeader) : null,
  };
}

export async function renderPreviewWav(payload: {
  title: string;
  bpm: number;
  beats_per_bar: number;
  notes: RollNote[];
  track_settings: Record<string, TrackConfig>;
  effects: EffectsConfig;
}) {
  return apiFetch<{
    audio_wav_b64: string;
    metrics: {
      duration_s: number;
      peak_db: number;
      rms_db: number;
      lufs_est: number;
      waveform: number[];
      spectrum: number[];
    };
  }>("/api/render-preview", {
    method: "POST",
    body: JSON.stringify({ ...payload, format: "wav" }),
  });
}

export function saveBlobToDisk(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

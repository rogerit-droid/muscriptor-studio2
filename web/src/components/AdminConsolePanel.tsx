import { useEffect, useState } from "react";
import { apiFetch } from "../api";
import type { UserProfile } from "../types";
import { Infinity as InfinityIcon, Save, Shield, Users } from "lucide-react";

export function AdminConsolePanel() {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [settings, setSettings] = useState<Record<string, string>>({
    GEMINI_API_KEY: "",
    API_BOX_KEY: "",
    API_BOX_URL: "https://api.box/v1",
  });
  const [msg, setMsg] = useState<string | null>(null);

  const loadOverview = () => {
    apiFetch<{ users: UserProfile[]; settings: Record<string, string> }>("/api/admin/overview")
      .then((res) => {
        setUsers(res.users);
        setSettings((prev) => ({ ...prev, ...res.settings }));
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadOverview();
  }, []);

  async function handleGrant(userId: string, addTokens: number, unlimited?: boolean) {
    await apiFetch(`/api/admin/users/${userId}/grant`, {
      method: "POST",
      body: JSON.stringify({ add_tokens: addTokens, unlimited }),
    });
    setMsg("Đã cập nhật quyền & token cho người dùng.");
    loadOverview();
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch("/api/admin/settings", {
      method: "POST",
      body: JSON.stringify({ settings }),
    });
    setMsg("Đã lưu cấu hình API Keys hệ thống.");
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-7 studio-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-[#4ad295]" />
            <h2 className="text-lg font-bold">Admin Console — Quản lý người dùng &amp; Token</h2>
          </div>
          <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#4ad295]/15 text-[#4ad295] text-xs font-bold">
            <InfinityIcon className="w-3.5 h-3.5" /> Admin Free Token Active
          </span>
        </div>

        {msg && <div className="p-2.5 rounded-lg bg-[#4ad295]/15 text-xs text-[#4ad295]">{msg}</div>}

        <div className="space-y-2 max-h-96 overflow-y-auto">
          {users.map((u) => (
            <div key={u.id} className="rounded-xl bg-[#0b0c10] border border-white/10 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <div className="font-bold text-white flex items-center gap-1.5">
                  {u.username}
                  {u.is_admin && (
                    <span className="px-1.5 py-0.5 rounded bg-[#ff5b7a] text-white text-[10px]">ADMIN</span>
                  )}
                  {u.unlimited_tokens && (
                    <span className="px-1.5 py-0.5 rounded bg-[#4ad295]/20 text-[#4ad295] text-[10px]">FREE ∞</span>
                  )}
                </div>
                <div className="text-[#8e92a4] font-mono">{u.email} • Gói: {u.plan_id}</div>
              </div>
              <div className="flex items-center gap-2">
                <span className="font-mono font-bold text-white">
                  {u.unlimited_tokens ? "∞ Tokens" : `${u.tokens_balance.toLocaleString()} t`}
                </span>
                <button
                  type="button"
                  onClick={() => void handleGrant(u.id, 1000)}
                  className="px-2 py-1 rounded bg-white/10 hover:bg-white/20 text-[11px]"
                >
                  +1,000t
                </button>
                {!u.is_admin && (
                  <button
                    type="button"
                    onClick={() => void handleGrant(u.id, 0, !u.unlimited_tokens)}
                    className="px-2 py-1 rounded bg-[#4ad295]/20 text-[#4ad295] text-[11px]"
                  >
                    {u.unlimited_tokens ? "Tắt Free ∞" : "Cấp Free ∞"}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      <form onSubmit={handleSaveSettings} className="lg:col-span-5 studio-card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Shield className="w-5 h-5 text-[#ff5b7a]" />
          <h2 className="text-lg font-bold">Cấu hình API Tự Động Hóa</h2>
        </div>
        <p className="text-xs text-[#aaacb9]">
          Lưu khóa API cá nhân cho hệ thống (hoặc cấu hình Environment Variables trên Vercel).
        </p>

        <div className="space-y-3 text-xs">
          <div>
            <label className="block text-[#aaacb9] mb-1">GEMINI_API_KEY (AI Lyrics &amp; Hòa âm)</label>
            <input
              type="password"
              value={settings.GEMINI_API_KEY || ""}
              onChange={(e) => setSettings((s) => ({ ...s, GEMINI_API_KEY: e.target.value }))}
              placeholder="AIza..."
              className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="block text-[#aaacb9] mb-1">API_BOX_KEY (Kết nối API.box Cloud)</label>
            <input
              type="password"
              value={settings.API_BOX_KEY || ""}
              onChange={(e) => setSettings((s) => ({ ...s, API_BOX_KEY: e.target.value }))}
              placeholder="Bearer key từ api.box"
              className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="block text-[#aaacb9] mb-1">API_BOX_URL</label>
            <input
              type="text"
              value={settings.API_BOX_URL || "https://api.box/v1"}
              onChange={(e) => setSettings((s) => ({ ...s, API_BOX_URL: e.target.value }))}
              className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 font-mono"
            />
          </div>
        </div>

        <button
          type="submit"
          className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#ff5b7a] to-[#ff8a5c] text-white font-bold text-sm inline-flex items-center justify-center gap-2"
        >
          <Save className="w-4 h-4" /> Lưu cấu hình API
        </button>
      </form>
    </div>
  );
}

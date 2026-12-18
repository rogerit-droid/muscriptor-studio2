import { useEffect, useState } from "react";
import {
  changePassword,
  fetchTokenHistory,
  subscribePlan,
  topupTokens,
} from "../api";
import type {
  CatalogData,
  SubscriptionPlan,
  TokenTransaction,
  UserProfile,
} from "../types";
import { Check, Coins, Crown, History, KeyRound, X, Zap } from "lucide-react";

export function BillingModal(props: {
  open: boolean;
  onClose: () => void;
  user: UserProfile;
  plan: SubscriptionPlan;
  catalog: CatalogData;
  onUserUpdated: (user: UserProfile, plan?: SubscriptionPlan) => void;
}) {
  const { open, onClose, user, plan, catalog, onUserUpdated } = props;
  const [tab, setTab] = useState<"plans" | "history" | "security">("plans");
  const [transactions, setTransactions] = useState<TokenTransaction[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");

  useEffect(() => {
    if (!open) return;
    fetchTokenHistory()
      .then((res) => setTransactions(res.transactions))
      .catch(() => {});
  }, [open, user.tokens_balance]);

  if (!open) return null;

  async function handleSubscribe(planId: string) {
    setBusyId(planId);
    setMsg(null);
    setErr(null);
    try {
      const res = await subscribePlan(planId);
      onUserUpdated(res.user, res.plan);
      setMsg(res.message);
      const hist = await fetchTokenHistory();
      setTransactions(hist.transactions);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleTopup(packId: string) {
    setBusyId(packId);
    setMsg(null);
    setErr(null);
    try {
      const res = await topupTokens(packId);
      onUserUpdated(res.user);
      setMsg(res.message);
      const hist = await fetchTokenHistory();
      setTransactions(hist.transactions);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleChangePw(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    setErr(null);
    try {
      const res = await changePassword(curPw, newPw);
      setMsg(res.message);
      setCurPw("");
      setNewPw("");
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="w-full max-w-4xl studio-card p-6 space-y-5 my-8">
        <div className="flex items-center justify-between border-b border-white/10 pb-4">
          <div>
            <h2 className="text-xl font-bold flex items-center gap-2">
              <Crown className="w-5 h-5 text-[#f5b942]" />
              Gói đăng ký, Token &amp; Tài khoản
            </h2>
            <p className="text-xs text-[#aaacb9] mt-0.5">
              Số dư hiện tại: <strong className="text-white font-mono">{user.tokens_balance.toLocaleString()} Tokens</strong> • Gói: <strong className="text-[#ff5b7a]">{plan.name}</strong>
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-2 rounded-lg hover:bg-white/10">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="flex gap-2">
          {[
            { id: "plans", label: "Gói đăng ký & Nạp Token", icon: Zap },
            { id: "history", label: "Lịch sử trừ Token theo khối lượng", icon: History },
            { id: "security", label: "Đổi mật khẩu", icon: KeyRound },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => { setTab(t.id as typeof tab); setMsg(null); setErr(null); }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition ${
                tab === t.id
                  ? "bg-[#ff5b7a] text-white"
                  : "bg-white/5 text-[#aaacb9] hover:text-white"
              }`}
            >
              <t.icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          ))}
        </div>

        {msg && <div className="p-3 rounded-xl bg-[#4ad295]/15 border border-[#4ad295]/40 text-xs text-[#4ad295]">{msg}</div>}
        {err && <div className="p-3 rounded-xl bg-[#ff5b7a]/15 border border-[#ff5b7a]/40 text-xs text-[#ff9aac]">{err}</div>}

        {tab === "plans" && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {catalog.plans.map((p) => {
                const isCurrent = p.id === user.plan_id;
                return (
                  <div
                    key={p.id}
                    className={`rounded-2xl border p-4 flex flex-col justify-between ${
                      isCurrent
                        ? "bg-[#ff5b7a]/10 border-[#ff5b7a]"
                        : "bg-[#0b0c10] border-white/10"
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-base">{p.name}</span>
                        <span className="font-mono text-xs px-2 py-0.5 rounded bg-white/10">
                          {p.monthly_tokens.toLocaleString()} t/tháng
                        </span>
                      </div>
                      <p className="text-[11px] text-[#aaacb9] mt-1">{p.tagline}</p>
                      <div className="text-2xl font-bold font-mono mt-3 mb-3">
                        {p.price_vnd === 0 ? "Miễn phí" : `${p.price_vnd.toLocaleString("vi-VN")}đ`}
                        {p.price_vnd > 0 && <span className="text-xs font-normal text-[#aaacb9]">/tháng</span>}
                      </div>
                      <ul className="space-y-1.5 text-xs text-[#d5d7e2]">
                        {p.features.map((f, i) => (
                          <li key={i} className="flex items-start gap-1.5">
                            <Check className="w-3.5 h-3.5 text-[#4ad295] shrink-0 mt-0.5" />
                            <span>{f}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void handleSubscribe(p.id)}
                      className={`mt-4 w-full py-2.5 rounded-xl text-xs font-bold transition ${
                        isCurrent
                          ? "bg-white/15 text-white hover:bg-white/25"
                          : "bg-gradient-to-r from-[#ff5b7a] to-[#ff8a5c] text-white"
                      }`}
                    >
                      {busyId === p.id
                        ? "Đang kích hoạt..."
                        : isCurrent
                          ? `Gia hạn (+${p.monthly_tokens.toLocaleString()} tokens)`
                          : `Chọn gói ${p.name}`}
                    </button>
                  </div>
                );
              })}
            </div>

            <div>
              <h3 className="text-sm font-bold mb-2.5 flex items-center gap-1.5">
                <Coins className="w-4 h-4 text-[#f5b942]" />
                Nạp thêm gói Token lẻ (cộng dồn ngay vào ví)
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {catalog.token_packs.map((pk) => (
                  <div key={pk.id} className="rounded-xl bg-[#0b0c10] border border-white/10 p-3.5 flex items-center justify-between">
                    <div>
                      <div className="text-xs font-bold text-white">{pk.name}</div>
                      <div className="text-[11px] text-[#4ad295]">{pk.bonus_label}</div>
                      <div className="text-sm font-mono font-bold mt-1">{pk.price_vnd.toLocaleString("vi-VN")}đ</div>
                    </div>
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void handleTopup(pk.id)}
                      className="px-3 py-1.5 rounded-lg bg-[#f5b942] text-[#0b0c10] text-xs font-bold hover:opacity-90"
                    >
                      Nạp ngay
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === "history" && (
          <div className="max-h-96 overflow-y-auto space-y-2">
            {transactions.length === 0 ? (
              <div className="text-sm text-[#8e92a4] text-center py-8">Chưa có giao dịch token nào.</div>
            ) : (
              transactions.map((tx) => (
                <div key={tx.id} className="rounded-xl bg-[#0b0c10] border border-white/10 px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <div className="font-semibold text-white">{tx.description}</div>
                    <div className="text-[11px] text-[#8e92a4] font-mono">
                      {new Date(tx.created_at).toLocaleString("vi-VN")} • Trước: {tx.balance_before} → Sau: {tx.balance_after}
                    </div>
                  </div>
                  <div className={`font-mono font-bold text-sm ${tx.tokens_delta >= 0 ? "text-[#4ad295]" : "text-[#ff5b7a]"}`}>
                    {tx.tokens_delta >= 0 ? `+${tx.tokens_delta}` : tx.tokens_delta}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === "security" && (
          <form onSubmit={handleChangePw} className="max-w-md space-y-3">
            <div>
              <label className="block text-xs text-[#aaacb9] mb-1">Mật khẩu hiện tại</label>
              <input
                type="password"
                required
                value={curPw}
                onChange={(e) => setCurPw(e.target.value)}
                className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#aaacb9] mb-1">Mật khẩu mới (tối thiểu 6 ký tự)</label>
              <input
                type="password"
                required
                minLength={6}
                value={newPw}
                onChange={(e) => setNewPw(e.target.value)}
                className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3 py-2 text-sm"
              />
            </div>
            <button type="submit" className="px-4 py-2 rounded-xl bg-[#ff5b7a] text-white text-xs font-bold">
              Cập nhật mật khẩu
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

import { useState } from "react";
import { createUserWithEmailAndPassword, GoogleAuthProvider, signInWithEmailAndPassword, signInWithPopup, signInWithRedirect } from "firebase/auth";
import { firebaseAuth } from "../lib/firebase";
import { checkUsername, linkFirebaseAccount, loginUser, registerUser } from "../api";
import { LANGUAGES, tr, type LangCode } from "../i18n";
import type { SubscriptionPlan, UserProfile } from "../types";
import { CheckCircle2, Coins, Globe, Music2, ShieldCheck, Sparkles } from "lucide-react";

export function AuthScreen(props: {
  lang: LangCode;
  onChangeLang: (l: LangCode) => void;
  onSuccess: (user: UserProfile, plan: SubscriptionPlan) => void;
}) {
  const { lang, onChangeLang, onSuccess } = props;
  const [mode, setMode] = useState<"login" | "register">("login");
  const [identifier, setIdentifier] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [googleNeedsLink, setGoogleNeedsLink] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [usernameStatus, setUsernameStatus] = useState<{
    available: boolean;
    suggestions: string[];
  } | null>(null);

  const passwordScore = (() => {
    let s = 0;
    if (password.length >= 6) s++;
    if (password.length >= 10) s++;
    if (/[A-Z]/.test(password) && /[a-z]/.test(password)) s++;
    if (/\d/.test(password) || /[^A-Za-z0-9]/.test(password)) s++;
    return s;
  })();

  async function handleCheckUsername(val: string) {
    setUsername(val);
    if (val.trim().length < 3) {
      setUsernameStatus(null);
      return;
    }
    try {
      const res = await checkUsername(val.trim());
      setUsernameStatus({ available: res.available, suggestions: res.suggestions });
    } catch {
      // ignore
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (googleNeedsLink) {
        const legacy = await loginUser(identifier, password);
        await linkFirebaseAccount(legacy.token);
        onSuccess(legacy.user, legacy.plan);
        return;
      }

      if (mode === "login") {
        // First prove ownership with the existing account system.
        const legacy = await loginUser(identifier, password);
        let firebaseCredential;
        try {
          firebaseCredential = await signInWithEmailAndPassword(firebaseAuth, legacy.user.email, password);
        } catch (firebaseError) {
          const code = (firebaseError as { code?: string }).code;
          if (code === "auth/user-not-found") {
            firebaseCredential = await createUserWithEmailAndPassword(firebaseAuth, legacy.user.email, password);
          } else if (code === "auth/invalid-credential" || code === "auth/wrong-password") {
            throw new Error("Tài khoản Firebase cùng email đã tồn tại nhưng mật khẩu khác. Hãy dùng Google Sign-In (nếu tài khoản được tạo bằng Google) hoặc khôi phục mật khẩu Firebase; tài khoản cũ vẫn được giữ nguyên.");
          } else {
            throw firebaseError;
          }
        }
        await firebaseCredential.user.getIdToken(true);
        await linkFirebaseAccount(legacy.token);
        onSuccess(legacy.user, legacy.plan);
      } else {
        if (password !== confirmPassword) throw new Error("Mật khẩu xác nhận không khớp.");
        const normalizedEmail = email.trim().toLowerCase();
        // Create the legacy profile first. If the backend is unavailable, do not
        // leave an orphan Firebase account that blocks the user's next attempt.
        const legacy = await registerUser({
          username: username.trim(),
          email: normalizedEmail,
          password,
          display_name: displayName.trim() || username.trim(),
        });
        let credential;
        try {
          credential = await createUserWithEmailAndPassword(firebaseAuth, normalizedEmail, password);
        } catch (firebaseError) {
          const code = (firebaseError as { code?: string }).code;
          if (code === "auth/email-already-in-use") {
            credential = await signInWithEmailAndPassword(firebaseAuth, normalizedEmail, password);
          } else {
            throw firebaseError;
          }
        }
        await credential.user.getIdToken(true);
        await linkFirebaseAccount(legacy.token);
        onSuccess(legacy.user, legacy.plan);
      }
    } catch (err) {
      const e2 = err as Error & { payload?: { suggestions?: string[] } };
      if (e2.payload?.suggestions?.length) {
        setUsernameStatus({ available: false, suggestions: e2.payload.suggestions });
      }
      setError(e2.message || "Không thể xác thực. Vui lòng thử lại.");
    } finally {
      setBusy(false);
    }
  }

  async function handleGoogleSignIn() {
    setError(null);
    setBusy(true);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      await signInWithPopup(firebaseAuth, provider);
      try {
        const { fetchMe } = await import("../api");
        const me = await fetchMe();
        onSuccess(me.user, me.plan);
      } catch {
        setGoogleNeedsLink(true);
        setMode("login");
        setError("Google đã đăng nhập thành công nhưng chưa liên kết với tài khoản AuraSonic cũ. Hãy nhập username/email và mật khẩu cũ bên dưới để xác minh quyền sở hữu.");
      }
    } catch (err) {
      const authError = err as Error & { code?: string };
      if (authError.code === "auth/popup-blocked" || authError.code === "auth/operation-not-supported-in-this-environment") {
        await signInWithRedirect(firebaseAuth, new GoogleAuthProvider());
        return;
      }
      setError(authError.code ? `Google Sign-In (${authError.code}): ${authError.message}` : authError.message || "Đăng nhập Google thất bại.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-5xl space-y-4">
        {/* Language Bar */}
        <div className="flex justify-end">
          <div className="inline-flex items-center gap-1.5 studio-card px-3 py-1.5">
            <Globe className="w-3.5 h-3.5 text-[#ff5b7a]" />
            {LANGUAGES.map((l) => (
              <button
                key={l.code}
                type="button"
                onClick={() => onChangeLang(l.code)}
                className={`px-2 py-0.5 rounded text-xs font-semibold transition ${
                  lang === l.code ? "bg-[#ff5b7a] text-white" : "text-[#aaacb9] hover:text-white"
                }`}
              >
                {l.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Left Showcase */}
          <div className="lg:col-span-6 studio-card p-8 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-3 mb-6">
                <img src="/muscriptor-mark-v4.svg" alt="AuraSonic" className="w-10 h-10" />
                <div>
                  <h1 className="text-2xl font-bold tracking-tight">{tr(lang, "brand")}</h1>
                  <p className="text-xs text-[#aaacb9]">
                    {tr(lang, "subtitle")} • {tr(lang, "ownerBadge")}
                  </p>
                </div>
              </div>

              <h2 className="font-serif text-4xl leading-tight mb-4 text-white">
                {tr(lang, "heroTitle")}
              </h2>
              <p className="text-sm text-[#aaacb9] leading-relaxed mb-6">
                {tr(lang, "heroDesc")}
              </p>

              <div className="space-y-3 text-sm">
                {[
                  { icon: Sparkles, text: "Suno AI Vocal Publisher (Web Audio + Web Speech đồng bộ nhịp)" },
                  { icon: Music2, text: "AI Video & Auto-Merger Studio (Spectrum, Circular Wave, Neon Particles)" },
                  { icon: ShieldCheck, text: "Thuật toán chống trùng tên (Slug + Base36) & Token Ledger" },
                  { icon: Coins, text: "Admin rogerchen (tranthanh071990pro@gmail.com): Free ∞ Tokens" },
                ].map((item, idx) => (
                  <div key={idx} className="flex items-center gap-3 text-[#d5d7e2]">
                    <item.icon className="w-4 h-4 text-[#ff5b7a] shrink-0" />
                    <span>{item.text}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-8 pt-5 border-t border-white/10 grid grid-cols-3 gap-3 text-xs">
              <div className="rounded-lg bg-white/5 p-3">
                <div className="text-[#aaacb9]">Starter Free</div>
                <div className="font-mono text-base font-bold text-white mt-0.5">500 Tokens</div>
              </div>
              <div className="rounded-lg bg-[#ff5b7a]/10 border border-[#ff5b7a]/30 p-3">
                <div className="text-[#ff8a9f]">Creator Pro</div>
                <div className="font-mono text-base font-bold text-white mt-0.5">5,000 Tokens</div>
              </div>
              <div className="rounded-lg bg-[#4ad295]/10 border border-[#4ad295]/30 p-3">
                <div className="text-[#4ad295]">Studio Master</div>
                <div className="font-mono text-base font-bold text-white mt-0.5">25,000 Tokens</div>
              </div>
            </div>
          </div>

          {/* Right Auth Form */}
          <div className="lg:col-span-6 studio-card p-8 flex flex-col justify-center">
            <div className="flex gap-2 p-1 rounded-xl bg-[#0b0c10] border border-white/10 mb-6">
              <button
                type="button"
                onClick={() => { setMode("login"); setGoogleNeedsLink(false); setError(null); }}
                className={`flex-1 py-2 rounded-lg text-sm font-medium transition ${
                  mode === "login" ? "bg-[#ff5b7a] text-white" : "text-[#aaacb9] hover:text-white"
                }`}
              >
                {tr(lang, "loginTitle")}
              </button>
              <button
                type="button"
                onClick={() => { setMode("register"); setGoogleNeedsLink(false); setError(null); }}
                className={`flex-1 py-2 rounded-lg text-sm font-medium transition ${
                  mode === "register" ? "bg-[#ff5b7a] text-white" : "text-[#aaacb9] hover:text-white"
                }`}
              >
                {tr(lang, "registerTitle")}
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleGoogleSignIn()}
              disabled={busy}
              className="w-full mb-4 py-2.5 rounded-xl border border-white/15 bg-white/5 text-white text-sm font-semibold hover:bg-white/10 disabled:opacity-50"
            >
              G  Tiếp tục với Google
            </button>
            {googleNeedsLink && (
              <div className="mb-4 rounded-lg border border-[#f5b942]/40 bg-[#f5b942]/10 px-3.5 py-2.5 text-xs text-[#f7d58b]">
                Tài khoản Google chưa liên kết. Đăng nhập bằng thông tin tài khoản AuraSonic cũ để ghép tài khoản an toàn.
              </div>
            )}
            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === "login" || googleNeedsLink ? (
                <div>
                  <label className="block text-xs text-[#aaacb9] mb-1.5">Username / Email</label>
                  <input
                    type="text"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="rogerchen hoặc tranthanh071990pro@gmail.com"
                    className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#ff5b7a]"
                  />
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-xs text-[#aaacb9] mb-1.5">
                      Username (Slug + Base36 Anti-Duplicate)
                    </label>
                    <input
                      type="text"
                      required
                      minLength={3}
                      value={username}
                      onChange={(e) => void handleCheckUsername(e.target.value)}
                      placeholder="vd: rogerchen"
                      className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#ff5b7a]"
                    />
                    {usernameStatus && (
                      <div className="mt-1.5 text-xs">
                        {usernameStatus.available ? (
                          <span className="inline-flex items-center gap-1 text-[#4ad295]">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Available
                          </span>
                        ) : (
                          <div className="text-[#f5b942] space-y-1">
                            <div>Suggestions:</div>
                            <div className="flex flex-wrap gap-1.5">
                              {usernameStatus.suggestions.map((s) => (
                                <button
                                  key={s}
                                  type="button"
                                  onClick={() => void handleCheckUsername(s)}
                                  className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white font-mono"
                                >
                                  {s}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-[#aaacb9] mb-1.5">Email</label>
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="tranthanh071990pro@gmail.com"
                        className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#ff5b7a]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#aaacb9] mb-1.5">Display Name</label>
                      <input
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="rogerchen"
                        className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#ff5b7a]"
                      />
                    </div>
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs text-[#aaacb9] mb-1.5">Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#ff5b7a]"
                />
                {mode === "register" && password.length > 0 && (
                  <div className="mt-1.5 flex items-center gap-2">
                    <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden flex gap-0.5">
                      {[1, 2, 3, 4].map((lvl) => (
                        <div
                          key={lvl}
                          className={`flex-1 transition ${
                            passwordScore >= lvl
                              ? passwordScore >= 3
                                ? "bg-[#4ad295]"
                                : "bg-[#f5b942]"
                              : "bg-transparent"
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {mode === "register" && (
                <div>
                  <label className="block text-xs text-[#aaacb9] mb-1.5">Confirm Password</label>
                  <input
                    type="password"
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-lg bg-[#0b0c10] border border-white/15 px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#ff5b7a]"
                  />
                </div>
              )}

              {error && (
                <div className="rounded-lg border border-[#ff5b7a]/40 bg-[#ff5b7a]/10 px-3.5 py-2.5 text-xs text-[#ff9aac]">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-[#ff5b7a] to-[#ff8a5c] text-white font-semibold text-sm hover:opacity-95 transition disabled:opacity-50"
              >
                {busy ? "..." : mode === "login" ? tr(lang, "loginTitle") : tr(lang, "registerTitle")}
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}

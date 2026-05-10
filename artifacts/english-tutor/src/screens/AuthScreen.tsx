import { useCallback, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Button } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import { Card } from "../components/ui/Card";
import { ThemeToggle } from "../components/ui/ThemeToggle";
import { getApiBase, GOOGLE_CLIENT_ID } from "../lib/api";
import { LogoIcon } from "../components/LogoIcon";

type AuthResponse = {
  token?: string;
  username?: string;
  status?: "verification_required";
  email?: string;
  error?: string;
};

export function AuthScreen({ onAuth }: { onAuth: (token: string, username: string) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [step, setStep] = useState<"auth" | "verify">("auth");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [verificationEmail, setVerificationEmail] = useState("");
  const [code, setCode] = useState("");
  const [resending, setResending] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const googleCallbackRef = useRef<((r: { credential: string }) => void) | null>(null);
  const googleBtnRef = useRef<HTMLDivElement>(null);
  const gsiReadyRef = useRef(false);

  // Resend-cooldown countdown
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = window.setTimeout(() => setResendCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [resendCooldown]);

  function handleAuthResponse(data: AuthResponse) {
    if (data.status === "verification_required") {
      setVerificationEmail(data.email ?? email.trim().toLowerCase());
      setCode("");
      setError("");
      setStep("verify");
      setResendCooldown(30);
      return;
    }
    if (data.token && data.username) {
      localStorage.setItem("auth_token", data.token);
      localStorage.setItem("auth_username", data.username);
      onAuth(data.token, data.username);
      return;
    }
    setError(data.error ?? "Something went wrong");
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const endpoint = mode === "signup" ? "/api/register" : "/api/login";
      const res = await fetch(`${getApiBase()}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = (await res.json()) as AuthResponse;
      handleAuthResponse(data);
    } catch {
      setError("Network error — please try again");
    } finally {
      setLoading(false);
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = code.replace(/\D/g, "");
    if (cleanCode.length !== 6) {
      setError("Code must be 6 digits");
      return;
    }
    setError("");
    setLoading(true);
    try {
      const res = await fetch(`${getApiBase()}/api/verify-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: verificationEmail, code: cleanCode }),
      });
      const data = (await res.json()) as AuthResponse;
      if (data.token && data.username) {
        localStorage.setItem("auth_token", data.token);
        localStorage.setItem("auth_username", data.username);
        onAuth(data.token, data.username);
      } else {
        setError(data.error ?? "Verification failed. Please try again.");
      }
    } catch {
      setError("Network error — please try again");
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (resendCooldown > 0 || resending) return;
    setError("");
    setResending(true);
    try {
      await fetch(`${getApiBase()}/api/resend-code`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: verificationEmail }),
      });
      setResendCooldown(30);
    } catch {
      setError("Couldn't resend code — please try again");
    } finally {
      setResending(false);
    }
  };

  const handleBackToAuth = () => {
    setStep("auth");
    setCode("");
    setError("");
  };

  // Reassign every render so the GIS callback always holds current state
  googleCallbackRef.current = async (response: { credential: string }) => {
    setGoogleLoading(true);
    setError("");
    try {
      const res = await fetch(`${getApiBase()}/api/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: response.credential }),
      });
      const data = (await res.json()) as AuthResponse;
      handleAuthResponse(data);
    } catch {
      setError("Network error — please try again");
    } finally {
      setGoogleLoading(false);
    }
  };

  const renderGoogleBtn = useCallback(() => {
    const el = googleBtnRef.current;
    if (!el || !window.google || !gsiReadyRef.current) return;
    el.innerHTML = "";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window.google.accounts.id as any).renderButton(el, {
      theme: "outline",
      size: "large",
      width: Math.min(el.offsetWidth || 360, 400),
      text: "continue_with",
      shape: "rectangular",
    });
  }, []);

  const setGoogleBtnRef = useCallback((node: HTMLDivElement | null) => {
    googleBtnRef.current = node;
    if (node) renderGoogleBtn();
  }, [renderGoogleBtn]);

  useEffect(() => {
    const clientId = GOOGLE_CLIENT_ID;
    if (!clientId) return;
    const init = () => {
      if (!window.google) return;
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: (r) => googleCallbackRef.current?.(r),
      });
      gsiReadyRef.current = true;
      renderGoogleBtn();
    };
    if (window.google) {
      init();
    } else {
      const script = document.querySelector<HTMLScriptElement>('script[src*="gsi/client"]');
      script?.addEventListener("load", init, { once: true });
    }
  }, [renderGoogleBtn]);

  useEffect(() => {
    if (step === "auth") renderGoogleBtn();
  }, [step, renderGoogleBtn]);

  return (
    <div className="min-h-[100svh] bg-bone text-coffee relative overflow-hidden flex flex-col">
      {/* Theme toggle, top right */}
      <div className="absolute top-4 right-4 z-20">
        <ThemeToggle />
      </div>

      {/* Decorative coral arc — pure aesthetic atmosphere, doesn't block clicks */}
      <svg
        className="absolute -bottom-32 -right-32 w-[28rem] h-[28rem] opacity-[0.12] pointer-events-none text-coral"
        viewBox="0 0 400 400"
        fill="none"
        aria-hidden
      >
        <circle cx="200" cy="200" r="170" stroke="currentColor" strokeWidth="64" />
      </svg>

      <div className="relative z-10 flex-1 flex items-center justify-center px-5 py-12">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: "easeOut" }}
          className="w-full max-w-[420px]"
        >
          {/* Wordmark */}
          <header className="text-center mb-10">
            <div className="flex justify-center mb-4">
              <LogoIcon size={64} withBackground />
            </div>
            <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-stone mb-3">
              Coach Aira
            </p>
            <h1 className="font-display text-[2.5rem] sm:text-[3.25rem] leading-[0.95] text-coffee">
              Confidence, one chat at a time.
            </h1>
            <p className="mt-3 text-stone text-sm sm:text-base leading-relaxed">
              A voice coach that listens, corrects gently, and remembers you.
            </p>
          </header>

          {/* Card */}
          <Card className="p-6 sm:p-7 shadow-xl shadow-coral/[0.06]">
            {step === "auth" ? (
              <>
                {/* Tab toggle — editorial underline style, not pill */}
                <div className="flex gap-6 border-b border-line mb-6">
                  {(["login", "signup"] as const).map((m) => {
                    const isActive = mode === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => { setMode(m); setError(""); }}
                        className="relative pb-3 text-sm font-semibold transition-colors min-h-[44px]"
                      >
                        <span className={isActive ? "text-coffee" : "text-stone hover:text-coffee"}>
                          {m === "login" ? "Log in" : "Create account"}
                        </span>
                        {isActive && (
                          <motion.span
                            layoutId="auth-tab-underline"
                            className="absolute -bottom-[1px] left-0 right-0 h-[2px] bg-coral rounded-full"
                            transition={{ type: "spring", stiffness: 500, damping: 35 }}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                <form onSubmit={handleSubmit} className="space-y-5">
                  <Input
                    label="Email address"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                    inputMode="email"
                  />
                  <Input
                    label="Password"
                    type="password"
                    autoComplete={mode === "signup" ? "new-password" : "current-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    required
                    hint={mode === "signup" ? "At least 8 characters" : undefined}
                  />

                  <AnimatePresence>
                    {error && (
                      <motion.div
                        initial={{ opacity: 0, y: -6, height: 0 }}
                        animate={{ opacity: 1, y: 0, height: "auto" }}
                        exit={{ opacity: 0, y: -6, height: 0 }}
                        transition={{ duration: 0.2 }}
                        className="px-4 py-3 rounded-[var(--radius-md)] bg-error/10 border border-error/30 text-error text-sm overflow-hidden"
                      >
                        {error}
                      </motion.div>
                    )}
                  </AnimatePresence>

                  <Button type="submit" size="lg" fullWidth loading={loading}>
                    {mode === "login" ? "Log in" : "Create account"}
                  </Button>
                </form>

                {GOOGLE_CLIENT_ID && (
                  <>
                    <div className="flex items-center gap-3 my-5">
                      <div className="flex-1 h-px bg-line" />
                      <span className="text-xs text-stone font-mono uppercase tracking-wider">or</span>
                      <div className="flex-1 h-px bg-line" />
                    </div>

                    <div className="relative w-full min-h-[44px]">
                      <div
                        ref={setGoogleBtnRef}
                        className="w-full flex justify-center [&_iframe]:!w-full"
                        style={{ pointerEvents: googleLoading ? "none" : "auto" }}
                      />
                      {googleLoading && (
                        <div className="absolute inset-0 flex items-center justify-center gap-3 rounded-[var(--radius-md)] bg-bone/95 dark:bg-roast/95 text-coffee text-sm font-semibold">
                          <span className="w-5 h-5 flex-shrink-0 border-2 border-stone/30 border-t-coral rounded-full animate-spin" />
                          Signing in…
                        </div>
                      )}
                    </div>
                  </>
                )}
              </>
            ) : (
              <>
                {/* Verification step */}
                <div className="text-center mb-6">
                  <div className="inline-flex w-12 h-12 rounded-full bg-coral/15 text-coral items-center justify-center mb-3" aria-hidden>
                    <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75" />
                    </svg>
                  </div>
                  <h2 className="font-display text-coffee text-xl mb-1">Check your email</h2>
                  <p className="text-stone text-sm leading-relaxed">
                    We sent a 6-digit code to<br />
                    <span className="text-coffee font-semibold break-all">{verificationEmail}</span>
                  </p>
                </div>

                <form onSubmit={handleVerify} className="space-y-5">
                  <Input
                    label="Verification code"
                    type="text"
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="000000"
                    maxLength={6}
                    required
                    hint="6-digit code, expires in 15 minutes"
                  />

                  <AnimatePresence>
                    {error && (
                      <motion.div
                        initial={{ opacity: 0, y: -6, height: 0 }}
                        animate={{ opacity: 1, y: 0, height: "auto" }}
                        exit={{ opacity: 0, y: -6, height: 0 }}
                        transition={{ duration: 0.2 }}
                        className="px-4 py-3 rounded-[var(--radius-md)] bg-error/10 border border-error/30 text-error text-sm overflow-hidden"
                      >
                        {error}
                      </motion.div>
                    )}
                  </AnimatePresence>

                  <Button type="submit" size="lg" fullWidth loading={loading} disabled={code.length !== 6}>
                    Verify and continue
                  </Button>

                  <div className="flex items-center justify-between gap-3 text-xs pt-1">
                    <button
                      type="button"
                      onClick={handleBackToAuth}
                      className="text-stone hover:text-coffee transition-colors min-h-[36px] px-1"
                    >
                      ← Use a different email
                    </button>
                    <button
                      type="button"
                      onClick={handleResend}
                      disabled={resendCooldown > 0 || resending}
                      className="text-coral hover:text-coral-strong font-semibold transition-colors disabled:text-stone disabled:hover:text-stone min-h-[36px] px-1"
                    >
                      {resendCooldown > 0
                        ? `Resend in ${resendCooldown}s`
                        : resending
                        ? "Sending…"
                        : "Resend code"}
                    </button>
                  </div>
                </form>
              </>
            )}
          </Card>

          {step === "auth" && (
            <p className="text-center text-stone text-sm mt-6">
              {mode === "login" ? "New here?" : "Already have an account?"}{" "}
              <button
                type="button"
                onClick={() => { setMode(mode === "login" ? "signup" : "login"); setError(""); }}
                className="text-coral hover:text-coral-strong font-semibold transition-colors underline-offset-4 hover:underline"
              >
                {mode === "login" ? "Create one" : "Log in"}
              </button>
            </p>
          )}
        </motion.div>
      </div>
    </div>
  );
}

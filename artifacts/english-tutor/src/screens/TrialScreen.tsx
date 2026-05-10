import { useCallback, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { useWebSocket } from "../hooks/useWebSocket";
import { useAudioPipeline } from "../hooks/useAudioPipeline";
import { useCalibration } from "../hooks/useCalibration";
import { API_ORIGIN, GOOGLE_CLIENT_ID, getApiBase } from "../lib/api";
import { VoiceOrb } from "../components/VoiceOrb";
import { Button } from "../components/ui/Button";
import { LogoIcon } from "../components/LogoIcon";
import type { SessionState } from "../lib/session-types";

type AuthResponse = {
  token?: string;
  username?: string;
  error?: string;
};

export function TrialScreen({
  onAuth,
  onSwitchToAuth,
  onBack,
}: {
  onAuth: (token: string, username: string) => void;
  onSwitchToAuth: () => void;
  onBack: () => void;
}) {
  const [sessionState, setSessionState] = useState<SessionState>("connecting");
  const [statusText, setStatusText] = useState("Connecting to Aira…");
  const [trialEnded, setTrialEnded] = useState(false);
  const [donePressedThisTurn, setDonePressedThisTurn] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const startedRef = useRef(false);
  const googleCbRef = useRef<((r: { credential: string }) => void) | null>(null);
  const googleBtnRef = useRef<HTMLDivElement>(null);
  const gsiReadyRef = useRef(false);

  const calibration = useCalibration();
  const ws = useWebSocket();
  const audio = useAudioPipeline({
    speechThreshold: calibration.threshold,
    callbacks: {
      onActivityStart: () => ws.send({ type: "activityStart" }),
      onActivityEnd: () => {},
      onMicAudioFrame: (buf) => ws.sendBinary(buf),
      setSessionState,
      setStatusText,
      isWsOpen: () => ws.isOpen(),
    },
  });

  // ── Google Sign-In ─────────────────────────────────────────────────────
  googleCbRef.current = async (response: { credential: string }) => {
    setGoogleLoading(true);
    try {
      const res = await fetch(`${getApiBase()}/api/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: response.credential }),
      });
      const data = (await res.json()) as AuthResponse;
      if (data.token && data.username) {
        localStorage.setItem("auth_token", data.token);
        localStorage.setItem("auth_username", data.username);
        onAuth(data.token, data.username);
      }
    } catch {
      /* silent */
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
    if (!GOOGLE_CLIENT_ID) return;
    const init = () => {
      if (!window.google) return;
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID!,
        callback: (r) => googleCbRef.current?.(r),
      });
      gsiReadyRef.current = true;
      renderGoogleBtn();
    };
    if (window.google) init();
    else {
      const s = document.querySelector<HTMLScriptElement>('script[src*="gsi/client"]');
      s?.addEventListener("load", init, { once: true });
    }
  }, [renderGoogleBtn]);

  useEffect(() => {
    if (trialEnded) renderGoogleBtn();
  }, [trialEnded, renderGoogleBtn]);

  // ── Connect on mount ───────────────────────────────────────────────────
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    (async () => {
    await audio.startAudio({});

    const wsOrigin = API_ORIGIN.replace(/^http/, "ws");
    const wsUrl = `${wsOrigin}/api/ws/guest-trial`;

    ws.connect({
      scenario: "guest_trial",
      token: "",
      wsUrl,
      handlers: {
        onOpen: () => setStatusText("Setting up Aira…"),
        onReady: () => {
          setSessionState("ai-speaking");
          setDonePressedThisTurn(false);
          setStatusText("Aira is speaking…");
        },
        onAudio: (data, mime) => audio.enqueueAiAudio(data, mime),
        onTurnComplete: () => {
          audio.handleTurnComplete();
          setDonePressedThisTurn(false);
        },
        onTrialEnd: () => {
          audio.stopAudio();
          setTrialEnded(true);
        },
        onGrammarCorrection: () => {},
        onCorrectionPrompt: () => {},
        onTranscript: () => {},
        onAssessmentComplete: () => {},
        onVadError: () => {},
        onSessionWarning: () => {},
        onSessionLimit: () => {
          audio.stopAudio();
          setTrialEnded(true);
        },
        onError: (msg) => {
          setErrorMsg(msg);
          setSessionState("error");
        },
        onWsError: () => {
          setErrorMsg("Connection error — please try again.");
          setSessionState("error");
        },
        onConnectTimeout: () => {
          setErrorMsg("Connection timed out. Please try again.");
          setSessionState("error");
        },
        onClose: () => {
          if (!trialEnded) {
            audio.stopAudio();
          }
        },
      },
    });
    })();

    return () => {
      ws.close();
      audio.stopAudio();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Enter key = "I'm Done"
  useEffect(() => {
    if (trialEnded || sessionState !== "listening") return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" && !donePressedThisTurn) {
        ws.send({ type: "user_done_speaking" });
        setDonePressedThisTurn(true);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [sessionState, donePressedThisTurn, trialEnded, ws]);

  return (
    <div className="min-h-[100svh] bg-bone text-coffee flex flex-col">
      {/* Header */}
      <header className="flex items-center justify-between px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <LogoIcon size={28} withBackground />
          <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-stone">
            Trial
          </span>
        </div>
        <button
          onClick={() => {
            ws.close();
            audio.stopAudio();
            onBack();
          }}
          className="text-xs text-stone hover:text-coffee transition-colors"
        >
          &larr; Back
        </button>
      </header>

      {/* Main area */}
      <div className="flex-1 flex flex-col items-center justify-center px-5 pb-8">
        <AnimatePresence mode="wait">
          {trialEnded ? (
            /* ── Auth prompt after trial ends ── */
            <motion.div
              key="auth"
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5 }}
              className="w-full max-w-sm text-center"
            >
              <div className="inline-flex w-14 h-14 rounded-full bg-coral/15 text-coral items-center justify-center mb-4">
                <svg className="w-7 h-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
                </svg>
              </div>
              <h2 className="font-display text-2xl text-coffee mb-2">
                That&apos;s a taste of Aira.
              </h2>
              <p className="text-stone text-sm leading-relaxed mb-6">
                Sign in to unlock full voice sessions — practice daily, track your progress, and watch the freeze disappear. Currently free. No credit card.
              </p>

              {GOOGLE_CLIENT_ID && (
                <div className="relative w-full min-h-[44px] mb-3">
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
              )}

              <button
                onClick={onSwitchToAuth}
                className="text-xs text-coral hover:text-coral-strong font-semibold transition-colors"
              >
                Sign in with email instead
              </button>
            </motion.div>
          ) : errorMsg ? (
            /* ── Error state ── */
            <motion.div
              key="error"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="text-center"
            >
              <p className="text-stone text-sm mb-4">{errorMsg}</p>
              <Button size="lg" onClick={onBack}>Go back</Button>
            </motion.div>
          ) : (
            /* ── Active session ── */
            <motion.div
              key="session"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="flex flex-col items-center gap-6 w-full max-w-sm"
            >
              {/* Status */}
              <p className="text-stone text-sm text-center">
                {sessionState === "connecting" && statusText}
                {sessionState === "ai-speaking" && "Aira is speaking…"}
                {sessionState === "listening" && "Your turn — speak, then tap \"I'm Done\""}
              </p>

              {/* VoiceOrb */}
              <VoiceOrb
                state={sessionState}
                micVolume={audio.micVolume}
                aiAnalyserRef={audio.aiAnalyserRef}
                aiAudioLevelRef={audio.aiAudioLevelRef}
                getAiAudioLevel={audio.getAiAudioLevel}
                size={200}
              />

              {/* I'm Done button */}
              {sessionState === "listening" && (
                <div className="flex flex-col items-center gap-1.5 w-full">
                  <p className="text-stone text-xs select-none">
                    Done speaking? Tap or press <kbd className="px-1.5 py-0.5 rounded bg-line/50 text-[10px] font-mono">Enter ↵</kbd>
                  </p>
                  <Button
                    size="lg"
                    fullWidth
                    disabled={donePressedThisTurn}
                    onClick={() => {
                      ws.send({ type: "user_done_speaking" });
                      setDonePressedThisTurn(true);
                    }}
                  >
                    I&apos;m Done
                  </Button>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

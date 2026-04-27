import { useEffect, useRef, useState, useCallback } from "react";
import { motion, AnimatePresence } from "motion/react";
import Dashboard from "./Dashboard";
import { StreakWidget, MilestoneToast, MILESTONES } from "./components/StreakWidget";
import { VoiceOrb } from "./components/VoiceOrb";
import { Button } from "./components/ui/Button";
import { Input } from "./components/ui/Input";
import { Card } from "./components/ui/Card";
import { TopBanner } from "./components/ui/TopBanner";
import { ThemeToggle } from "./components/ui/ThemeToggle";
import { BottomNav, type NavKey } from "./components/ui/BottomNav";

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential: string }) => void;
          }) => void;
          prompt: () => void;
        };
      };
    };
  }
}

type SessionState = "idle" | "connecting" | "ready" | "listening" | "ai-speaking" | "error";

type Correction = {
  id: string;
  original: string;
  corrected: string;
  mistakeType: string;
};

type Scenario = {
  key: string;
  label: string;
  description: string;
};

const SCENARIOS: Scenario[] = [
  {
    key: "job_interview",
    label: "Job Interview",
    description: "Practise answering tough interview questions with a strict hiring manager",
  },
  {
    key: "casual_chat",
    label: "Casual Chat",
    description: "Have a relaxed, free-flowing conversation on any topic you like",
  },
];

function ScenarioIcon({ scenarioKey, className }: { scenarioKey: string; className?: string }) {
  const common = { fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (scenarioKey === "job_interview") {
    return (
      <svg className={className} {...common}>
        <path d="M20 7H4a1 1 0 00-1 1v11a1 1 0 001 1h16a1 1 0 001-1V8a1 1 0 00-1-1z" />
        <path d="M16 7V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v2" />
        <path d="M3 13h18" />
      </svg>
    );
  }
  // casual_chat
  return (
    <svg className={className} {...common}>
      <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" />
      <path d="M8 10h.01M12 10h.01M16 10h.01" />
    </svg>
  );
}

const WS_PATH = "/api/ws/gemini-live";
// In production, VITE_API_URL is injected at build time pointing at the API Cloud Run service.
// In dev, falls back to the same host (Vite proxy handles /api routing).
const API_ORIGIN = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "")
  ?? `${window.location.protocol}//${window.location.host}`;

const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined;

function getApiBase(): string {
  return API_ORIGIN;
}

function getWsUrl(scenario: string, token: string, vadThreshold?: number): string {
  const wsOrigin = API_ORIGIN.replace(/^http/, "ws"); // https→wss, http→ws
  const params = new URLSearchParams({ scenario, token });
  if (vadThreshold !== undefined) {
    params.set("vadThreshold", vadThreshold.toFixed(2));
  }
  return `${wsOrigin}${WS_PATH}?${params.toString()}`;
}

function downsampleBuffer(buffer: Float32Array, inputSampleRate: number, outputSampleRate: number): Float32Array {
  if (inputSampleRate === outputSampleRate) return buffer;
  const sampleRateRatio = inputSampleRate / outputSampleRate;
  const newLength = Math.round(buffer.length / sampleRateRatio);
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * sampleRateRatio);
    let accum = 0, count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
      accum += buffer[i];
      count++;
    }
    result[offsetResult] = accum / count;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function decodeGeminiAudio(base64Str: string): Float32Array {
  const binaryStr = atob(base64Str);
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  // Use DataView with explicit little-endian flag to prevent waveform inversion
  const dataView = new DataView(bytes.buffer);
  const float32Data = new Float32Array(Math.floor(bytes.length / 2));
  for (let i = 0; i < float32Data.length; i++) {
    const int16 = dataView.getInt16(i * 2, true); // true = force little-endian
    float32Data[i] = int16 / 32768.0;
  }
  return float32Data;
}

function CorrectionCard({ correction }: { correction: Correction }) {
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.22, ease: "easeOut" }}
      className="bg-cream rounded-[var(--radius-md)] border border-line p-4 space-y-2.5"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 text-error font-mono font-bold text-base leading-none shrink-0">✗</span>
        <p className="text-stone text-sm leading-snug line-through decoration-error/40">{correction.original}</p>
      </div>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 text-coffee font-mono font-bold text-base leading-none shrink-0">✓</span>
        <p className="text-coffee text-sm font-medium leading-snug">{correction.corrected}</p>
      </div>
      <span className="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-mono uppercase tracking-wider bg-spark/30 text-coffee border border-spark/60">
        {correction.mistakeType}
      </span>
    </motion.div>
  );
}

// ──────────────────────────────────────────────────────────
// Auth screen
// ──────────────────────────────────────────────────────────
function AuthScreen({ onAuth }: { onAuth: (token: string, username: string) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const googleCallbackRef = useRef<((r: { credential: string }) => void) | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const endpoint = mode === "signup" ? "/api/register" : "/api/login";
      const res = await fetch(`${getApiBase()}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = (await res.json()) as { token?: string; username?: string; error?: string };
      if (!res.ok) {
        setError(data.error ?? "Something went wrong");
      } else if (data.token && data.username) {
        localStorage.setItem("auth_token", data.token);
        localStorage.setItem("auth_username", data.username);
        onAuth(data.token, data.username);
      }
    } catch {
      setError("Network error — please try again");
    } finally {
      setLoading(false);
    }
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
      const data = (await res.json()) as { token?: string; username?: string; error?: string };
      if (!res.ok) {
        setError(data.error ?? "Google sign-in failed");
      } else if (data.token && data.username) {
        localStorage.setItem("auth_token", data.token);
        localStorage.setItem("auth_username", data.username);
        onAuth(data.token, data.username);
      }
    } catch {
      setError("Network error — please try again");
    } finally {
      setGoogleLoading(false);
    }
  };

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) return;
    const init = () => {
      if (!window.google) return;
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: (r) => googleCallbackRef.current?.(r),
      });
    };
    if (window.google) {
      init();
    } else {
      const script = document.querySelector<HTMLScriptElement>('script[src*="gsi/client"]');
      script?.addEventListener("load", init, { once: true });
    }
  }, []);

  const handleGoogleClick = () => {
    if (!window.google || !GOOGLE_CLIENT_ID) return;
    window.google.accounts.id.prompt();
  };

  return (
    <div className="min-h-[100dvh] bg-bone text-coffee relative overflow-hidden flex flex-col">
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
            <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-stone mb-3">
              Coach Aria
            </p>
            <h1 className="font-display text-[2.5rem] sm:text-[3.25rem] leading-[0.95] text-coffee">
              English you can <em className="font-voice text-coral text-[2.75rem] sm:text-[3.5rem]">feel</em>.
            </h1>
            <p className="mt-3 text-stone text-sm sm:text-base leading-relaxed">
              A voice coach that listens, corrects gently, and remembers you.
            </p>
          </header>

          {/* Card */}
          <Card className="p-6 sm:p-7 shadow-xl shadow-coral/[0.06]">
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
                label="Username"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="how should we call you?"
                required
                inputMode="text"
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

                <button
                  type="button"
                  onClick={handleGoogleClick}
                  disabled={googleLoading}
                  className="w-full flex items-center justify-center gap-3 px-4 py-3 rounded-[var(--radius-md)] border border-line bg-bone dark:bg-roast text-coffee text-sm font-semibold transition-colors hover:bg-line/40 disabled:opacity-50 disabled:cursor-not-allowed min-h-[44px]"
                >
                  <svg viewBox="0 0 24 24" className="w-5 h-5 flex-shrink-0" aria-hidden>
                    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/>
                    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
                  </svg>
                  {googleLoading ? "Signing in…" : "Continue with Google"}
                </button>
              </>
            )}
          </Card>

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
        </motion.div>
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────────────────
// Main app
// ──────────────────────────────────────────────────────────
type OnboardingStep = "welcome" | "assessment" | "result";

export default function App() {
  const [screen, setScreen] = useState<"auth" | "app" | "dashboard" | "onboarding">(() => {
    const t = localStorage.getItem("auth_token");
    return t ? "app" : "auth";
  });
  const [token, setToken] = useState<string | null>(() => localStorage.getItem("auth_token"));
  const [authUsername, setAuthUsername] = useState<string | null>(() => localStorage.getItem("auth_username"));
  const [onboardingStep, setOnboardingStep] = useState<OnboardingStep>("welcome");
  const [assessmentResult, setAssessmentResult] = useState<{ level: number; message: string } | null>(null);
  const [assessmentSkipped, setAssessmentSkipped] = useState(false);
  const [showSkipButton, setShowSkipButton] = useState(false);

  const [sessionState, setSessionState] = useState<SessionState>("idle");
  const [connectingExtended, setConnectingExtended] = useState(false);
  const [statusText, setStatusText] = useState("Press 'Start Training' to begin");
  const [micVolume, setMicVolume] = useState(0);
  const [micRmsDebug, setMicRmsDebug] = useState(0);
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState("");
  const [micTestStatus, setMicTestStatus] = useState<"idle" | "testing" | "granted" | "denied">("idle");
  const [micTestMessage, setMicTestMessage] = useState("");
  const [corrections, setCorrections] = useState<Correction[]>([]);
  const [selectedScenario, setSelectedScenario] = useState<string | null>(null);
  const [correctionPrompt, setCorrectionPrompt] = useState<{ original: string; corrected: string } | null>(null);
  const [showMobileFeedback, setShowMobileFeedback] = useState(false);

  const [currentStreak, setCurrentStreak] = useState(0);
  const [longestStreak, setLongestStreak] = useState(0);
  const [weekActivity, setWeekActivity] = useState<boolean[]>(Array(7).fill(false));
  const [milestoneStreak, setMilestoneStreak] = useState<number | null>(null);
  const [vadWarning, setVadWarning] = useState(false);
  const vadWarningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [topBanner, setTopBanner] = useState<{ message: string; tone: "info" | "warning" | "error" } | null>(null);
  const topBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionLimitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showAudioPrompt, setShowAudioPrompt] = useState(false);
  const shownMilestonesRef = useRef<Set<number>>(new Set());

  const wsRef = useRef<WebSocket | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const turnCompleteReceivedRef = useRef(false);
  const isAiSpeakingRef = useRef(false);
  const isMicActiveRef = useRef(false);
  const animFrameRef = useRef<number>(0);
  const sessionActiveRef = useRef(false);
  const isBargeInActiveRef = useRef(false);
  const needsSpeechStateResetRef = useRef(false);
  const connTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const assessmentTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepAliveOscRef = useRef<OscillatorNode | null>(null);
  const pendingGreetingChunks = useRef<Array<{ base64Data: string; mimeType?: string }>>([]);
  const isFirstChunkOfTurnRef = useRef(true);

  const fetchStreakData = useCallback(async (authToken: string) => {
    try {
      const res = await fetch(`${getApiBase()}/api/dashboard`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        currentStreak?: number;
        longestStreak?: number;
        weekActivity?: boolean[];
      };
      const streak = data.currentStreak ?? 0;
      setCurrentStreak(streak);
      setLongestStreak(data.longestStreak ?? 0);
      setWeekActivity(data.weekActivity ?? Array(7).fill(false));
      if (streak > 0 && MILESTONES[streak] && !shownMilestonesRef.current.has(streak)) {
        shownMilestonesRef.current.add(streak);
        setMilestoneStreak(streak);
        setTimeout(() => setMilestoneStreak(null), 6000);
      }
    } catch {
    }
  }, []);

  // Fluency signal accumulators
  const fluencySignalsRef = useRef<{
    pauseMs: number[];
    wordCounts: number[];
    longWordCounts: number[];
    lastActivityEndMs: number | null;
  }>({ pauseMs: [], wordCounts: [], longWordCounts: [], lastActivityEndMs: null });

  const checkOnboardingStatus = useCallback(async (authToken: string) => {
    try {
      const res = await fetch(`${getApiBase()}/api/onboarding-status`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { needsOnboarding: boolean };
        if (data.needsOnboarding) {
          setOnboardingStep("welcome");
          setScreen("onboarding");
        } else {
          setScreen("app");
        }
      } else {
        setScreen("app");
      }
    } catch {
      setScreen("app");
    }
  }, []);

  const handleAuth = useCallback(async (newToken: string, username: string) => {
    setToken(newToken);
    setAuthUsername(username);
    await checkOnboardingStatus(newToken);
    await fetchStreakData(newToken);
  }, [checkOnboardingStatus, fetchStreakData]);

  const handleLogout = useCallback(() => {
    localStorage.removeItem("auth_token");
    localStorage.removeItem("auth_username");
    localStorage.removeItem("auth_user_id");
    setToken(null);
    setAuthUsername(null);
    setScreen("auth");
    setSelectedScenario(null);
    setCorrections([]);
    setShowMobileFeedback(false);
    setSessionState("idle");
    setOnboardingStep("welcome");
    setAssessmentResult(null);
  }, []);

  const stopAiAudio = useCallback(() => {
    if (keepAliveOscRef.current) {
      try { keepAliveOscRef.current.stop(); } catch {}
      keepAliveOscRef.current = null;
    }
    if (masterGainRef.current && audioCtxRef.current) {
      const now = audioCtxRef.current.currentTime;
      masterGainRef.current.gain.cancelScheduledValues(0);
      masterGainRef.current.gain.setValueAtTime(0, now);
    }
    activeSourcesRef.current.forEach((src) => {
      try { src.stop(); } catch {}
    });
    activeSourcesRef.current.clear();
    nextPlayTimeRef.current = 0;
    turnCompleteReceivedRef.current = false;
    isAiSpeakingRef.current = false;
    isFirstChunkOfTurnRef.current = true;
  }, []);

  const enqueueAiAudio = useCallback(
    async (base64Data: string, mimeType?: string) => {
      if (!audioCtxRef.current || !masterGainRef.current) return;

      // Stop the keep-alive oscillator on the very first real audio chunk
      if (keepAliveOscRef.current) {
        try { keepAliveOscRef.current.stop(); } catch {}
        keepAliveOscRef.current = null;
      }

      // Resume if suspended; queue chunk for later if resume fails (no user gesture)
      if (audioCtxRef.current.state !== "running") {
        try {
          await audioCtxRef.current.resume();
        } catch {
          pendingGreetingChunks.current.push({ base64Data, mimeType });
          setShowAudioPrompt(true);
          return;
        }
      }
      if (audioCtxRef.current.state !== "running") {
        pendingGreetingChunks.current.push({ base64Data, mimeType });
        setShowAudioPrompt(true);
        return;
      }

      const float32Data = decodeGeminiAudio(base64Data);

      // Parse the actual sample rate Gemini reports (typically 24000 for Live API)
      const rateMatch = mimeType?.match(/rate=(\d+)/);
      const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;

      const buffer = audioCtxRef.current.createBuffer(1, float32Data.length, sampleRate);
      buffer.getChannelData(0).set(float32Data);

      const isFirstChunkOfTurn = isFirstChunkOfTurnRef.current;

      // Apply a short linear fade-in to the first buffer of each turn to eliminate
      // the click/pop caused by a waveform jump from silence to a non-zero first sample
      if (isFirstChunkOfTurn) {
        const channelData = buffer.getChannelData(0);
        const fadeFrames = Math.min(256, channelData.length); // ~10ms at 24kHz
        for (let i = 0; i < fadeFrames; i++) {
          channelData[i] *= i / fadeFrames;
        }
      }

      // Ramp masterGain from its current value to 1 over 15ms — eliminates the
      // instantaneous 0→1 gain jump that causes a click, especially after barge-in
      const now = audioCtxRef.current.currentTime;
      masterGainRef.current.gain.cancelScheduledValues(now);
      masterGainRef.current.gain.setValueAtTime(masterGainRef.current.gain.value, now);
      masterGainRef.current.gain.linearRampToValueAtTime(1, now + 0.015);

      const currentTime = audioCtxRef.current.currentTime;
      const FIRST_CHUNK_BUFFER = 0.05; // 50ms — first-chunk lookahead

      // Every turn now starts with nextPlayTimeRef === 0 (reset on turnComplete + stopAiAudio)
      // so all turns use the consistent FIRST_CHUNK_BUFFER path
      if (nextPlayTimeRef.current === 0) {
        nextPlayTimeRef.current = currentTime + FIRST_CHUNK_BUFFER;
      } else if (nextPlayTimeRef.current < currentTime - 0.5) {
        // Safety net: stale by >500ms — re-anchor with 80ms lookahead
        nextPlayTimeRef.current = currentTime + 0.08;
      } else if (nextPlayTimeRef.current < currentTime) {
        // Slightly behind — catch up with 10ms padding
        nextPlayTimeRef.current = currentTime + 0.01;
      }

      const source = audioCtxRef.current.createBufferSource();
      source.buffer = buffer;
      source.connect(masterGainRef.current);
      activeSourcesRef.current.add(source);

      source.onended = () => {
        activeSourcesRef.current.delete(source);
        if (activeSourcesRef.current.size === 0 && turnCompleteReceivedRef.current) {
          turnCompleteReceivedRef.current = false;
          // Audio has fully drained — safe to reset playback timers for the next turn
          nextPlayTimeRef.current = 0;
          isFirstChunkOfTurnRef.current = true;
          isAiSpeakingRef.current = false;
          // Keep AudioContext alive for mic capture after AI stops speaking
          if (audioCtxRef.current?.state === "suspended") {
            audioCtxRef.current.resume().catch(() => {});
          }
          if (isMicActiveRef.current) {
            setSessionState("listening");
            setStatusText("Speak naturally — pause when done");
          }
        }
      };

      source.start(nextPlayTimeRef.current);
      nextPlayTimeRef.current += buffer.duration;

      if (isFirstChunkOfTurn) {
        isFirstChunkOfTurnRef.current = false;
      }

      if (!isAiSpeakingRef.current) {
        isAiSpeakingRef.current = true;
        setSessionState("ai-speaking");
        setStatusText("AI is speaking...");
      }
    },
    []
  );

  const handleResumeAudio = useCallback(async () => {
    if (!audioCtxRef.current) return;
    try {
      await audioCtxRef.current.resume();
    } catch {}
    if (audioCtxRef.current.state === "running") {
      setShowAudioPrompt(false);
      if (pendingGreetingChunks.current.length > 0) {
        const queued = [...pendingGreetingChunks.current];
        pendingGreetingChunks.current = [];
        for (const chunk of queued) {
          await enqueueAiAudio(chunk.base64Data, chunk.mimeType);
        }
      }
    }
  }, [enqueueAiAudio]);

  const stopSession = useCallback((showError?: { message: string }) => {
    sessionActiveRef.current = false;
    isMicActiveRef.current = false;
    isBargeInActiveRef.current = false;

    if (connTimeoutRef.current) {
      clearTimeout(connTimeoutRef.current);
      connTimeoutRef.current = null;
    }

    stopAiAudio();
    pendingGreetingChunks.current = [];

    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = 0;
    }
    if (processorRef.current) { processorRef.current.disconnect(); processorRef.current = null; }
    if (sourceNodeRef.current) { sourceNodeRef.current.disconnect(); sourceNodeRef.current = null; }
    if (analyserRef.current) { analyserRef.current.disconnect(); analyserRef.current = null; }
    if (masterGainRef.current) { masterGainRef.current.disconnect(); masterGainRef.current = null; }
    if (mediaStreamRef.current) { mediaStreamRef.current.getTracks().forEach((t) => t.stop()); mediaStreamRef.current = null; }
    if (audioCtxRef.current) { audioCtxRef.current.close(); audioCtxRef.current = null; }
    if (wsRef.current) { wsRef.current.close(); wsRef.current = null; }

    setMicVolume(0);
    setCorrections([]);
    setCorrectionPrompt(null);
    setShowMobileFeedback(false);
    setVadWarning(false);
    setShowAudioPrompt(false);
    if (vadWarningTimerRef.current) { clearTimeout(vadWarningTimerRef.current); vadWarningTimerRef.current = null; }
    if (sessionLimitTimerRef.current) { clearTimeout(sessionLimitTimerRef.current); sessionLimitTimerRef.current = null; }
    if (showError) {
      setSessionState("error");
      setStatusText(showError.message);
    } else {
      setSessionState("idle");
      setStatusText("Press 'Start Training' to begin");
    }
  }, [stopAiAudio]);

  const skipAssessment = useCallback(async () => {
    if (assessmentTimeoutRef.current) {
      clearTimeout(assessmentTimeoutRef.current);
      assessmentTimeoutRef.current = null;
    }
    setShowSkipButton(false);
    stopSession();
    const DEFAULT_LEVEL = 5;
    const authToken = localStorage.getItem("auth_token");
    let saved = false;
    if (authToken) {
      for (let attempt = 0; attempt < 2 && !saved; attempt++) {
        try {
          const res = await fetch(`${getApiBase()}/api/save-initial-level`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${authToken}` },
            body: JSON.stringify({ level: DEFAULT_LEVEL }),
          });
          if (res.ok) {
            saved = true;
          }
        } catch {
        }
      }
    }
    if (!saved) {
      setSessionState("error");
      setStatusText("Couldn't save your level — please check your connection and try again.");
      setShowSkipButton(true);
      return;
    }
    setAssessmentSkipped(true);
    setAssessmentResult({ level: DEFAULT_LEVEL, message: "We've set your starting level to 5. You can always adjust it as you practice!" });
    setOnboardingStep("result");
  }, [stopSession]);

  const interruptAi = useCallback(() => {
    if (!sessionActiveRef.current) return;
    if (!isAiSpeakingRef.current) return;
    stopAiAudio();
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "interrupt" }));
    }
    setSessionState("listening");
    setStatusText("Speak now...");
  }, [stopAiAudio]);

  const handleBargeInStart = useCallback(() => {
    if (!sessionActiveRef.current) return;
    if (isBargeInActiveRef.current) return;
    isBargeInActiveRef.current = true;
    stopAiAudio();
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "bargeInStart" }));
    }
    setSessionState("listening");
    setStatusText("Hold to speak — release when done");
  }, [stopAiAudio]);

  const handleBargeInEnd = useCallback(() => {
    if (!isBargeInActiveRef.current) return;
    isBargeInActiveRef.current = false;
    needsSpeechStateResetRef.current = true;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "bargeInEnd" }));
    }
    setStatusText("Speak naturally — pause when done");
  }, []);

  const handleMessage = useCallback(
    (event: MessageEvent) => {
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(event.data as string); } catch { return; }

      const type = msg.type as string;
      if (type === "ready") {
        if (connTimeoutRef.current) {
          clearTimeout(connTimeoutRef.current);
          connTimeoutRef.current = null;
        }
        // Persist the server-assigned userId so it is available across the session
        const serverUserId = msg.userId as number | null | undefined;
        if (serverUserId != null) {
          localStorage.setItem("auth_user_id", String(serverUserId));
        }
        setSessionState("ai-speaking");
        setStatusText("AI is speaking...");
      } else if (type === "audio") {
        enqueueAiAudio(msg.data as string, msg.mimeType as string | undefined);
      } else if (type === "turnComplete") {
        setCorrectionPrompt(null);
        // Ensure AudioContext is running so the mic analyser works immediately
        if (audioCtxRef.current?.state === "suspended") {
          audioCtxRef.current.resume().catch(() => {});
        }
        if (activeSourcesRef.current.size === 0) {
          // Nothing still playing — safe to reset immediately for the next turn
          nextPlayTimeRef.current = 0;
          isFirstChunkOfTurnRef.current = true;
          isAiSpeakingRef.current = false;
          if (isMicActiveRef.current) {
            setSessionState("listening");
            setStatusText("Speak naturally — pause when done");
          }
        } else {
          // Audio still draining — defer reset to source.onended to avoid overlap
          turnCompleteReceivedRef.current = true;
        }
      } else if (type === "grammar_correction") {
        const data = msg.data as { original: string; corrected: string; type: string } | undefined;
        if (data) {
          const newCorrection: Correction = {
            id: crypto.randomUUID(),
            original: data.original,
            corrected: data.corrected,
            mistakeType: data.type,
          };
          setCorrections((prev) => [newCorrection, ...prev]);
        }
      } else if (type === "correction_prompt") {
        setCorrectionPrompt({
          original: msg.original as string ?? "",
          corrected: msg.corrected as string ?? "",
        });
      } else if (type === "transcript") {
        const text = (msg.text as string) ?? "";
        const words = text.trim().split(/\s+/).filter(Boolean);
        const wordCount = words.length;
        const longWordCount = words.filter((w) => w.replace(/[^a-zA-Z]/g, "").length > 7).length;
        if (wordCount > 0) {
          fluencySignalsRef.current.wordCounts.push(wordCount);
          fluencySignalsRef.current.longWordCounts.push(longWordCount);
        }
      } else if (type === "assessment_complete") {
        const level = msg.level as number;
        const message = msg.message as string;
        if (assessmentTimeoutRef.current) {
          clearTimeout(assessmentTimeoutRef.current);
          assessmentTimeoutRef.current = null;
        }
        setShowSkipButton(false);
        setAssessmentSkipped(false);
        stopSession();
        setAssessmentResult({ level, message });
        setOnboardingStep("result");
      } else if (type === "vad_error") {
        setVadWarning(true);
        if (vadWarningTimerRef.current) clearTimeout(vadWarningTimerRef.current);
        vadWarningTimerRef.current = setTimeout(() => setVadWarning(false), 8000);
      } else if (type === "sessionWarning") {
        const minutesLeft = (msg.minutesLeft as number) ?? 2;
        const dailyMinutesRemaining = msg.dailyMinutesRemaining as number | undefined;
        const text = dailyMinutesRemaining != null
          ? `Session ending in ${minutesLeft} minutes. You have ${dailyMinutesRemaining} minutes of practice left today.`
          : `Session ending in ${minutesLeft} minutes`;
        setTopBanner({ message: text, tone: "warning" });
        if (topBannerTimerRef.current) clearTimeout(topBannerTimerRef.current);
        topBannerTimerRef.current = setTimeout(() => setTopBanner(null), 10000);
      } else if (type === "sessionLimit") {
        const message = (msg.message as string) ?? "Session limit reached. Start a new session to continue.";
        setTopBanner({ message, tone: "warning" });
        if (topBannerTimerRef.current) { clearTimeout(topBannerTimerRef.current); topBannerTimerRef.current = null; }
        if (sessionLimitTimerRef.current) clearTimeout(sessionLimitTimerRef.current);
        sessionLimitTimerRef.current = setTimeout(() => {
          stopSession();
          sessionLimitTimerRef.current = null;
        }, 3000);
      } else if (type === "error") {
        const message = (msg.message as string) ?? "Something went wrong";
        setTopBanner({ message, tone: "error" });
        if (topBannerTimerRef.current) { clearTimeout(topBannerTimerRef.current); topBannerTimerRef.current = null; }
        stopSession({ message });
      }
    },
    [enqueueAiAudio, stopSession, fluencySignalsRef]
  );

  const startSession = useCallback(async (scenarioOverride?: string) => {
    if (!token) return;
    try {
      fluencySignalsRef.current = { pauseMs: [], wordCounts: [], longWordCounts: [], lastActivityEndMs: null };
      // Clear any leftover banner from a previous session so the user starts clean
      if (topBannerTimerRef.current) { clearTimeout(topBannerTimerRef.current); topBannerTimerRef.current = null; }
      setTopBanner(null);
      setSessionState("connecting");
      setStatusText("Connecting...");

      const audioConstraints: MediaTrackConstraints = {
        noiseSuppression: true,
        echoCancellation: true,
        autoGainControl: false,
        channelCount: 1,
        sampleRate: 48000,
      };
      if (selectedMicId) audioConstraints.deviceId = { exact: selectedMicId };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      mediaStreamRef.current = stream;

      // Log which mic device is actually active
      const micTrack = stream.getAudioTracks()[0];
      if (micTrack) {
        const s = micTrack.getSettings();
        console.log("Session mic — label:", micTrack.label || "(no label)", "| deviceId:", s.deviceId || "(none)", "| sampleRate:", s.sampleRate, "| readyState:", micTrack.readyState);
      }

      // Use the browser's native sample rate — we downsample manually to 16kHz before sending
      const audioCtx = new AudioContext();
      await audioCtx.resume();
      audioCtxRef.current = audioCtx;

      // Warm up the audio subsystem with a 10ms silent buffer so the first real AI
      // audio chunk doesn't cause a click or pop from a cold audio engine start
      const warmUpBuf = audioCtx.createBuffer(1, Math.ceil(audioCtx.sampleRate * 0.01), audioCtx.sampleRate);
      const warmUpSrc = audioCtx.createBufferSource();
      warmUpSrc.buffer = warmUpBuf;
      warmUpSrc.connect(audioCtx.destination);
      warmUpSrc.start();

      // Keep the AudioContext engine active during the 1-4s greeting gap so it
      // never auto-suspends before Gemini's first audio chunk arrives.
      // The oscillator is silent (gain=0) and stopped by enqueueAiAudio on first chunk.
      const keepAliveOsc = audioCtx.createOscillator();
      const keepAliveGain = audioCtx.createGain();
      keepAliveGain.gain.setValueAtTime(0, audioCtx.currentTime);
      keepAliveOsc.connect(keepAliveGain);
      keepAliveGain.connect(audioCtx.destination);
      keepAliveOsc.start();
      keepAliveOscRef.current = keepAliveOsc;

      const masterGain = audioCtx.createGain();
      masterGain.gain.value = 1;
      masterGain.connect(audioCtx.destination);
      masterGainRef.current = masterGain;

      // Fix 1: mic source connects ONLY to the processing chain — NOT to destination
      const source = audioCtx.createMediaStreamSource(stream);
      sourceNodeRef.current = source;

      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyserRef.current = analyser;
      source.connect(analyser);

      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      processorRef.current = processor;
      analyser.connect(processor);
      // Fix 1 cont: route processor through a silent gain so Chrome keeps it alive
      //             but mic audio is never sent to speakers
      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;
      processor.connect(silentGain);
      silentGain.connect(audioCtx.destination);

      const ws = new WebSocket(getWsUrl(scenarioOverride ?? selectedScenario ?? "casual_chat", token));
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      // 7-second timeout — fires only if Gemini never sends setupComplete (ready).
      // Cleared in handleMessage on "ready", so this only kills genuinely hung connections.
      connTimeoutRef.current = setTimeout(() => {
        wsRef.current?.close();
        stopSession({ message: "Connection timed out. Please try again." });
      }, 7000);

      ws.onopen = () => setStatusText("Setting up AI session...");
      ws.onmessage = handleMessage;
      ws.onerror = () => stopSession({ message: "Connection error — please try again" });
      ws.onclose = (e) => {
        if (e.code === 4401) {
          handleLogout();
          return;
        }
        // Submit fluency signals silently before stopping
        const signals = fluencySignalsRef.current;
        const pauseArr = signals.pauseMs;
        const avgPauseMs = pauseArr.length > 0 ? pauseArr.reduce((a, b) => a + b, 0) / pauseArr.length : 2000;
        const wordArr = signals.wordCounts;
        const avgWords = wordArr.length > 0 ? wordArr.reduce((a, b) => a + b, 0) / wordArr.length : 5;
        const totalWords = wordArr.reduce((a, b) => a + b, 0);
        const totalLongWords = signals.longWordCounts.reduce((a, b) => a + b, 0);
        const vocabRatio = totalWords > 0 ? totalLongWords / totalWords : 0;
        // turnCount = number of speech segments with transcription (engagement signal)
        const turnCount = wordArr.length;
        if (wordArr.length > 0 || pauseArr.length > 0) {
          const savedToken = localStorage.getItem("auth_token");
          if (savedToken) {
            fetch(`${getApiBase()}/api/sessions/fluency`, {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${savedToken}` },
              body: JSON.stringify({ pauseMs: avgPauseMs, avgWords, vocabRatio, turnCount }),
            }).catch(() => {});
          }
        }
        if (e.code !== 1000 && sessionActiveRef.current) {
          console.warn("WebSocket Disconnected - Session Lost");
          stopSession({ message: `Disconnected (${e.code}) — please try again` });
        }
      };

      let isSpeaking = false;
      let silenceFrames = 0;
      let speechFrameCount = 0;
      let rmsUpdateCounter = 0;
      const SPEECH_THRESHOLD = 0.008;
      const SILENCE_FRAMES_TO_END = scenarioOverride === "onboarding" ? 40 : 24;
      // onboarding: ~1700ms silence before ending turn (back to original — earlier
      //   "stuck listening" complaint was actually a model-side tool-call loop, not VAD)
      // regular: ~1000ms silence before ending turn
      const MIN_SPEECH_FRAMES = 8;      // user must speak ≥ ~400ms before activityEnd can fire
      let prevBargeInActive = false;
      let suppressedFrameCount = 0;

      processor.onaudioprocess = (e) => {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
        if (isAiSpeakingRef.current) return;

        const input = e.inputBuffer.getChannelData(0);

        // Compute RMS for client-side activity detection
        let sumSq = 0;
        for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
        const rms = Math.sqrt(sumSq / input.length);

        // Update debug RMS display ~10 times/sec (every 2 frames ≈ 100ms)
        rmsUpdateCounter++;
        if (rmsUpdateCounter % 2 === 0) {
          setMicRmsDebug(rms);
        }

        if (needsSpeechStateResetRef.current) {
          needsSpeechStateResetRef.current = false;
          isSpeaking = false;
          silenceFrames = 0;
          speechFrameCount = 0;
        }

        if (!isBargeInActiveRef.current) {
          if (rms > SPEECH_THRESHOLD) {
            silenceFrames = 0;
            if (!isSpeaking) {
              isSpeaking = true;
              speechFrameCount = 0;
              console.log("ACTIVITY START — rms:", rms.toFixed(4));
              // Track pause duration: time since last speech end
              const lastEnd = fluencySignalsRef.current.lastActivityEndMs;
              if (lastEnd !== null) {
                const pauseMs = Date.now() - lastEnd;
                // Only track pauses < 30s (avoid counting long idle gaps)
                if (pauseMs < 30000) {
                  fluencySignalsRef.current.pauseMs.push(pauseMs);
                }
              }
              wsRef.current.send(JSON.stringify({ type: "activityStart" }));
            } else {
              speechFrameCount++;
            }
          } else if (isSpeaking) {
            silenceFrames++;
            if (silenceFrames >= SILENCE_FRAMES_TO_END && speechFrameCount >= MIN_SPEECH_FRAMES) {
              isSpeaking = false;
              silenceFrames = 0;
              speechFrameCount = 0;
              fluencySignalsRef.current.lastActivityEndMs = Date.now();
              console.log("ACTIVITY END — silence frames:", SILENCE_FRAMES_TO_END);
              wsRef.current.send(JSON.stringify({ type: "activityEnd" }));
            }
          }
        }

        if (import.meta.env.DEV) {
          const bargeInNow = isBargeInActiveRef.current;
          if (bargeInNow && !prevBargeInActive) {
            suppressedFrameCount = 0;
            console.log("[barge-in] audio suppression started");
          } else if (!bargeInNow && prevBargeInActive && suppressedFrameCount > 0) {
            console.log(`[barge-in] audio suppression ended — ${suppressedFrameCount} frame(s) dropped`);
            suppressedFrameCount = 0;
          }
          if (bargeInNow) suppressedFrameCount++;
          prevBargeInActive = bargeInNow;
        }

        if (
          wsRef.current &&
          wsRef.current.readyState === WebSocket.OPEN &&
          sessionActiveRef.current &&
          !isAiSpeakingRef.current
        ) {
          const downsampled = downsampleBuffer(input, audioCtx.sampleRate, 16000);
          const int16Data = new Int16Array(downsampled.length);
          for (let i = 0; i < downsampled.length; i++) {
            const s = Math.max(-1, Math.min(1, downsampled[i]));
            int16Data[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
          }
          wsRef.current.send(int16Data.buffer);
        }
      };

      const dataArray = new Uint8Array(analyser.frequencyBinCount);

      const updateVolume = () => {
        // Chrome auto-suspends AudioContext when audio output goes idle.
        // Resume it every frame so the analyser and onaudioprocess keep working.
        if (audioCtx.state === "suspended") {
          audioCtx.resume().catch(() => {});
        }
        analyser.getByteFrequencyData(dataArray);
        const avg = dataArray.reduce((sum, v) => sum + v, 0) / dataArray.length;
        const normalized = Math.min(1, avg / 80);
        setMicVolume(normalized);
        animFrameRef.current = requestAnimationFrame(updateVolume);
      };

      sessionActiveRef.current = true;
      isMicActiveRef.current = true;
      animFrameRef.current = requestAnimationFrame(updateVolume);
    } catch (err) {
      const isDomEx = err instanceof DOMException;
      const isPermission = isDomEx && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
      const isNotFound = isDomEx && err.name === "NotFoundError";
      const msg = err instanceof Error ? err.message : String(err);
      console.error("startSession failed:", err);
      stopSession({
        message: isPermission
          ? "Microphone access was denied. Allow microphone permission in your browser and try again."
          : isNotFound
          ? "No microphone found. Plug in a mic and try again."
          : `Failed to start: ${msg}`,
      });
    }
  }, [handleMessage, handleLogout, selectedMicId, selectedScenario, stopAiAudio, stopSession, token]);

  useEffect(() => {
    return () => { stopSession(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // One-time cleanup: purge any stale Gemini session resumption tokens that
  // were stored by previous versions of the app. These caused Aria to resume
  // old sessions mid-stream, leading to garbled openings.
  useEffect(() => {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("session_token_uid_")) keysToRemove.push(key);
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  }, []);

  // Resume AudioContext on any user interaction — browsers auto-suspend it
  // when there is no audio output, which kills mic capture.
  useEffect(() => {
    const resume = () => {
      if (audioCtxRef.current?.state === "suspended") {
        audioCtxRef.current.resume().catch(() => {});
      }
    };
    document.addEventListener("click", resume);
    document.addEventListener("touchend", resume);
    return () => {
      document.removeEventListener("click", resume);
      document.removeEventListener("touchend", resume);
    };
  }, []);

  // Enumerate available microphone devices; re-run when devices change
  const enumerateMicDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setMicDevices(all.filter((d) => d.kind === "audioinput"));
    } catch {}
  }, []);

  useEffect(() => {
    enumerateMicDevices();
    navigator.mediaDevices.addEventListener("devicechange", enumerateMicDevices);
    return () => navigator.mediaDevices.removeEventListener("devicechange", enumerateMicDevices);
  }, [enumerateMicDevices]);

  // Explicitly request mic permission and confirm to the user
  const testMicrophone = useCallback(async () => {
    setMicTestStatus("testing");
    setMicTestMessage("Requesting microphone access…");
    try {
      const constraints: MediaStreamConstraints = selectedMicId
        ? { audio: { deviceId: { exact: selectedMicId } } }
        : { audio: true };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      const track = stream.getAudioTracks()[0];
      const settings = track?.getSettings();
      console.log(
        "Mic test — label:", track?.label || "(no label)",
        "| deviceId:", settings?.deviceId || "(none)",
        "| sampleRate:", settings?.sampleRate,
      );
      stream.getTracks().forEach((t) => t.stop());
      await enumerateMicDevices(); // re-enumerate to get labels now permission is granted
      setMicTestStatus("granted");
      setMicTestMessage(`Mic access granted: "${track?.label || "Unknown device"}"`);
    } catch (err) {
      console.error("Mic test failed:", err);
      setMicTestStatus("denied");
      setMicTestMessage(`Mic error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [selectedMicId, enumerateMicDevices]);

  // Check onboarding status on initial load when already authenticated
  useEffect(() => {
    const storedToken = localStorage.getItem("auth_token");
    if (storedToken && screen === "app") {
      checkOnboardingStatus(storedToken);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (token && screen === "app") {
      fetchStreakData(token);
    }
  }, [token, screen, fetchStreakData]);

  const prevSessionStateRef = useRef<SessionState>("idle");
  useEffect(() => {
    const wasActive = prevSessionStateRef.current !== "idle" && prevSessionStateRef.current !== "error";
    const isNowIdle = sessionState === "idle";
    if (wasActive && isNowIdle && token) {
      setTimeout(() => fetchStreakData(token), 1500);
    }
    prevSessionStateRef.current = sessionState;
  }, [sessionState, token, fetchStreakData]);

  // After 5 seconds in "connecting", switch the loading copy to a longer reassurance.
  useEffect(() => {
    if (sessionState !== "connecting") {
      setConnectingExtended(false);
      return;
    }
    const id = window.setTimeout(() => setConnectingExtended(true), 5000);
    return () => window.clearTimeout(id);
  }, [sessionState]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !e.repeat && sessionActiveRef.current) {
        e.preventDefault();
        interruptAi();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [interruptAi]);

  useEffect(() => {
    const onGlobalRelease = () => { handleBargeInEnd(); };
    window.addEventListener("pointerup", onGlobalRelease);
    window.addEventListener("touchend", onGlobalRelease);
    return () => {
      window.removeEventListener("pointerup", onGlobalRelease);
      window.removeEventListener("touchend", onGlobalRelease);
    };
  }, [handleBargeInEnd]);

  useEffect(() => {
    if (screen === "onboarding" && onboardingStep === "assessment") {
      setShowSkipButton(false);
      assessmentTimeoutRef.current = setTimeout(() => {
        setShowSkipButton(true);
      }, 3 * 60 * 1000);
    } else {
      if (assessmentTimeoutRef.current) {
        clearTimeout(assessmentTimeoutRef.current);
        assessmentTimeoutRef.current = null;
      }
      setShowSkipButton(false);
    }
    return () => {
      if (assessmentTimeoutRef.current) {
        clearTimeout(assessmentTimeoutRef.current);
        assessmentTimeoutRef.current = null;
      }
    };
  }, [screen, onboardingStep]);

  // ── Auth screen ──
  if (screen === "auth") {
    return <AuthScreen onAuth={handleAuth} />;
  }

  // ── Dashboard screen ──
  if (screen === "dashboard") {
    return <Dashboard token={token!} onBack={() => setScreen("app")} />;
  }

  // ── Onboarding: Welcome ──
  if (screen === "onboarding" && onboardingStep === "welcome") {
    return (
      <div className="min-h-[100dvh] bg-bone text-coffee relative overflow-hidden flex flex-col">
        <div className="absolute top-4 right-4 z-20"><ThemeToggle /></div>
        <svg
          className="absolute -top-32 -left-32 w-[24rem] h-[24rem] opacity-[0.10] pointer-events-none text-coral"
          viewBox="0 0 400 400" fill="none" aria-hidden
        >
          <circle cx="200" cy="200" r="170" stroke="currentColor" strokeWidth="48" />
        </svg>

        <div className="relative z-10 flex-1 flex items-center justify-center px-5 py-12">
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: "easeOut" }}
            className="w-full max-w-[440px] space-y-8"
          >
            <header className="text-center">
              <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-stone mb-3">Meet your coach</p>
              <h1 className="font-display text-[4rem] sm:text-[5rem] leading-[0.9] text-coffee">
                Coach <em className="font-voice text-coral text-[4.25rem] sm:text-[5.25rem]">Aria</em>
              </h1>
              <p className="mt-3 text-stone text-sm sm:text-base leading-relaxed max-w-sm mx-auto">
                Your personal English coach. Warm, patient, and listening — always.
              </p>
            </header>

            <Card className="p-6 shadow-lg shadow-coral/[0.05] space-y-5">
              <p className="text-coffee text-[15px] leading-relaxed">
                Aria will ask you <span className="font-semibold">3 short questions</span> to understand where you are. About <span className="font-mono">2 min</span>.
              </p>
              <ol className="space-y-3">
                {[
                  "Tell me about yourself",
                  "What do you do every day?",
                  "What is your goal for learning English?",
                ].map((q, i) => (
                  <li key={i} className="flex items-start gap-3">
                    <span className="font-mono text-[11px] text-coral mt-1.5 w-5 shrink-0">0{i + 1}</span>
                    <span className="font-voice text-coffee text-lg leading-snug">"{q}"</span>
                  </li>
                ))}
              </ol>
              <p className="text-stone text-xs leading-relaxed pt-1 border-t border-line">
                No judgement. No grammar correction during the assessment. Just you talking.
              </p>
            </Card>

            <Button
              size="lg"
              fullWidth
              onClick={() => {
                setOnboardingStep("assessment");
                startSession("onboarding");
              }}
            >
              Start assessment
            </Button>

            <div className="text-center">
              <button
                onClick={handleLogout}
                className="text-stone hover:text-coffee text-xs transition-colors min-h-[44px] px-4"
              >
                Log out
              </button>
            </div>
          </motion.div>
        </div>
      </div>
    );
  }

  // ── Onboarding: Assessment ──
  if (screen === "onboarding" && onboardingStep === "assessment") {
    return (
      <div className="min-h-[100dvh] bg-bone text-coffee relative overflow-hidden flex flex-col">
        <TopBanner
          message={topBanner?.message ?? null}
          tone={topBanner?.tone}
          onDismiss={() => {
            if (topBannerTimerRef.current) { clearTimeout(topBannerTimerRef.current); topBannerTimerRef.current = null; }
            setTopBanner(null);
          }}
        />
        <TopBanner
          message={vadWarning ? "Microphone issue detected — your audio is still being sent. Try speaking again or check your mic if problems continue." : null}
          tone="warning"
          onDismiss={() => setVadWarning(false)}
        />

        <div className="absolute top-4 right-4 z-20"><ThemeToggle /></div>

        <div className="relative z-10 flex-1 flex flex-col items-center justify-center text-center gap-10 px-5 py-10">
          <div className="space-y-2">
            <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-stone">Fluency assessment</p>
            <h2 className="font-voice text-3xl sm:text-4xl text-coffee">
              {sessionState === "listening" ? "I'm listening." :
               sessionState === "ai-speaking" ? "Take your time…" :
               sessionState === "connecting"
                 ? (connectingExtended ? "Almost ready… this can take a few seconds" : "Aria is warming up…")
                 :
               "Coach Aria is listening"}
            </h2>
          </div>

          <VoiceOrb state={sessionState} micVolume={micVolume} size={220} />

          <div className="space-y-3 max-w-sm">
            {sessionState === "connecting" ? (
              <div className="flex justify-center items-center gap-1.5 h-7" aria-label="Loading">
                {[0, 1, 2].map((i) => (
                  <span
                    key={i}
                    className="w-2 h-2 rounded-full bg-coral/70"
                    style={{
                      animation: "aria-loading-dot 1.2s ease-in-out infinite",
                      animationDelay: `${i * 0.18}s`,
                    }}
                  />
                ))}
              </div>
            ) : (
              <p className="font-voice text-xl text-stone min-h-[1.75rem]">{statusText}</p>
            )}
            {sessionState !== "idle" && sessionState !== "error" && sessionState !== "connecting" && (
              <div className="flex gap-[3px] items-center justify-center h-5">
                {Array.from({ length: 24 }).map((_, i) => (
                  <span
                    key={i}
                    className="w-[2px] rounded-full bg-coral/70"
                    style={{
                      height: `${4 + micVolume * 18}px`,
                      opacity: 0.3 + micVolume * 0.7,
                      transition: "height 0.08s ease-out, opacity 0.08s ease-out",
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          {sessionState === "ai-speaking" && (
            <Button variant="danger" size="md" onClick={interruptAi} aria-label="Tap to interrupt">
              <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
              Interrupt
            </Button>
          )}

          {(showSkipButton || sessionState === "error") && (
            <div className="flex flex-col items-center gap-2">
              {showSkipButton && sessionState !== "error" && (
                <p className="text-stone text-xs">Taking longer than expected?</p>
              )}
              <Button variant="outline" size="md" onClick={skipAssessment}>
                Skip assessment
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── Onboarding: Result ──
  if (screen === "onboarding" && onboardingStep === "result") {
    const level = assessmentResult?.level ?? 5;
    const message = assessmentResult?.message ?? "You're ready to start learning!";
    const levelLabel =
      level <= 3 ? "Beginner" :
      level <= 5 ? "Elementary" :
      level <= 7 ? "Intermediate" :
      level <= 9 ? "Advanced" :
      "Near-Native";

    return (
      <div className="min-h-[100dvh] bg-bone text-coffee relative overflow-hidden flex flex-col">
        <div className="absolute top-4 right-4 z-20"><ThemeToggle /></div>

        <div className="relative z-10 flex-1 flex items-center justify-center px-5 py-12">
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: "easeOut" }}
            className="w-full max-w-[440px] text-center space-y-10"
          >
            <header className="space-y-2">
              <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-stone">
                {assessmentSkipped ? "Starting level set" : "Assessment complete"}
              </p>
              <h1 className="font-display text-3xl text-coffee">
                Your starting level
              </h1>
              {assessmentSkipped && (
                <p className="text-stone text-sm pt-1">Aria will fine-tune this as you practice.</p>
              )}
            </header>

            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ delay: 0.1, type: "spring", stiffness: 200, damping: 22 }}
              className="relative mx-auto"
            >
              <div className="font-display-soft text-coral leading-none flex items-baseline justify-center gap-2">
                <span className="text-[8rem] sm:text-[10rem] font-light tabular-nums">{level}</span>
                <span className="text-2xl text-stone font-mono">/10</span>
              </div>
            </motion.div>

            <Card className="p-5">
              <p className="font-voice text-coffee text-xl leading-relaxed">
                {message}
              </p>
            </Card>

            <div className="space-y-3">
              <div className="flex justify-center gap-1.5">
                {Array.from({ length: 10 }).map((_, i) => (
                  <motion.div
                    key={i}
                    initial={{ scaleY: 0 }}
                    animate={{ scaleY: 1 }}
                    transition={{ delay: 0.4 + i * 0.04, duration: 0.18 }}
                    className={`h-2 flex-1 rounded-full origin-center ${i < level ? "bg-coral" : "bg-line"}`}
                  />
                ))}
              </div>
              <p className="font-mono text-[11px] uppercase tracking-widest text-stone">{levelLabel}</p>
            </div>

            <Button
              size="lg"
              fullWidth
              onClick={() => {
                setScreen("app");
                setOnboardingStep("welcome");
                setAssessmentResult(null);
                setAssessmentSkipped(false);
              }}
            >
              Start learning
            </Button>
          </motion.div>
        </div>
      </div>
    );
  }

  const isActive = sessionState !== "idle";

  const feedbackPanel = (
    <>
      <div className="px-5 py-4 border-b border-line flex items-center justify-between shrink-0">
        <div>
          <h2 className="font-display text-coffee text-base">Feedback</h2>
          <p className="text-stone text-xs mt-0.5 font-sans">Gentle corrections, in real time</p>
        </div>
        <div className="flex items-center gap-2">
          {corrections.length > 0 && (
            <span className="px-2 py-1 rounded-full bg-spark/30 text-coffee text-[11px] font-mono font-semibold border border-spark/60">
              {corrections.length}
            </span>
          )}
          <button
            onClick={() => setShowMobileFeedback(false)}
            className="md:hidden w-11 h-11 flex items-center justify-center rounded-full bg-bone text-stone hover:text-coffee border border-line"
            aria-label="Close feedback"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      <AnimatePresence>
        {correctionPrompt && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.22 }}
            className="mx-4 mt-4 px-4 py-3 rounded-[var(--radius-md)] bg-spark/20 border border-spark/60"
          >
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-coffee/70 mb-2">Repeat after me</p>
            <p className="font-voice text-coffee text-lg leading-snug break-words">
              "{correctionPrompt.corrected}"
            </p>
            <p className="text-stone text-xs mt-1 line-through leading-snug break-words font-sans">
              "{correctionPrompt.original}"
            </p>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {corrections.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-56 text-center gap-3">
            <div className="w-12 h-12 rounded-full bg-bone border border-line flex items-center justify-center">
              <svg className="w-5 h-5 text-stone" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 002.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 00-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 00.75-.75 2.25 2.25 0 00-.1-.664m-5.8 0A2.251 2.251 0 0113.5 2.25H15c1.012 0 1.867.668 2.15 1.586" />
              </svg>
            </div>
            <div>
              <p className="font-display text-coffee text-base">Nothing to correct yet</p>
              <p className="text-stone text-xs mt-1 font-sans">Mistakes appear here as you practice</p>
            </div>
          </div>
        ) : (
          <AnimatePresence initial={false}>
            {corrections.map((c) => <CorrectionCard key={c.id} correction={c} />)}
          </AnimatePresence>
        )}
      </div>
    </>
  );

  return (
    <div className="min-h-[100dvh] bg-bone text-coffee flex flex-col md:flex-row relative overflow-x-hidden">
      {milestoneStreak !== null && (
        <MilestoneToast streak={milestoneStreak} onDismiss={() => setMilestoneStreak(null)} />
      )}
      <TopBanner
        message={topBanner?.message ?? null}
        tone={topBanner?.tone}
        onDismiss={() => {
          if (topBannerTimerRef.current) { clearTimeout(topBannerTimerRef.current); topBannerTimerRef.current = null; }
          setTopBanner(null);
        }}
      />
      <TopBanner
        message={vadWarning ? "Microphone issue detected — your audio is still being sent. Try speaking again or check your mic if problems continue." : null}
        tone="warning"
        onDismiss={() => setVadWarning(false)}
      />

      {/* Top bar */}
      <div className="absolute top-3 right-3 md:top-5 md:right-5 z-20 flex items-center gap-2">
        {authUsername && (
          <span className="hidden sm:inline-block font-mono text-[11px] uppercase tracking-widest text-stone mr-1">
            {authUsername}
          </span>
        )}
        <ThemeToggle />
        {!isActive && (
          <Button
            variant="soft"
            size="sm"
            onClick={() => setScreen("dashboard")}
            className="hidden md:inline-flex"
            leftIcon={
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z" />
              </svg>
            }
          >
            Progress
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={handleLogout} className="hidden md:inline-flex">Log out</Button>
      </div>

      {/* Hero column */}
      <div className="relative z-10 flex flex-col items-center justify-center flex-1 gap-9 md:gap-12 px-5 md:px-10 pt-20 pb-28 md:py-12 text-center min-w-0">
        <header className="space-y-1.5 max-w-full">
          <p className="font-mono text-[10px] uppercase tracking-[0.3em] text-stone">
            {isActive ? "Live session" : "Coach Aria"}
          </p>
          {isActive ? (
            <h1 className="font-voice text-coffee text-3xl md:text-4xl leading-tight">
              {sessionState === "listening" ? "I'm listening." :
               sessionState === "ai-speaking" ? "Take your time…" :
               sessionState === "connecting"
                 ? (connectingExtended ? "Almost ready… this can take a few seconds" : "Aria is warming up…")
                 :
               sessionState === "error" ? "Something went off." :
               "Ready when you are."}
            </h1>
          ) : (
            <h1 className="font-display text-coffee text-3xl md:text-5xl leading-[0.95]">
              What would you like<br />
              to <em className="font-voice text-coral">practise</em> today?
            </h1>
          )}
        </header>

        {isActive && <VoiceOrb state={sessionState} micVolume={micVolume} size={220} />}

        <div className="space-y-2.5 max-w-md w-full">
          {sessionState === "connecting" ? (
            <div className="flex justify-center items-center gap-1.5 h-6" aria-label="Loading">
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  className="w-2 h-2 rounded-full bg-coral/70"
                  style={{
                    animation: "aria-loading-dot 1.2s ease-in-out infinite",
                    animationDelay: `${i * 0.18}s`,
                  }}
                />
              ))}
            </div>
          ) : (
            <p className="text-stone text-sm md:text-base min-h-[1.5rem] leading-snug break-words font-sans">{statusText}</p>
          )}
          {isActive && sessionState !== "error" && sessionState !== "connecting" && (
            <div className="flex gap-[3px] items-center justify-center h-5">
              {Array.from({ length: 28 }).map((_, i) => (
                <span
                  key={i}
                  className="w-[2px] rounded-full bg-coral/60"
                  style={{
                    height: `${4 + micVolume * 18}px`,
                    opacity: 0.3 + micVolume * 0.7,
                    transition: "height 0.08s ease-out, opacity 0.08s ease-out",
                  }}
                />
              ))}
            </div>
          )}
          {/* Mic-debug box only in dev — kept small and out of the way */}
          {import.meta.env.DEV && isActive && sessionState !== "error" && (
            <div className="mx-auto max-w-xs rounded-[var(--radius-md)] bg-cream border border-line px-3 py-2 text-left font-mono text-[11px] leading-relaxed space-y-0.5">
              <p className="text-stone uppercase tracking-widest text-[9px]">Mic debug</p>
              <p>
                <span className="text-stone">RMS </span>
                <span className={micRmsDebug > 0.008 ? "text-coral font-bold" : "text-coffee"}>{micRmsDebug.toFixed(4)}</span>
                <span className="text-stone"> · threshold 0.0080</span>
              </p>
              {micRmsDebug === 0 && (
                <p className="text-amber text-[10px] leading-tight pt-1 border-t border-line mt-1">
                  RMS is 0 — try opening the app in a new tab if you're in an embedded preview.
                </p>
              )}
            </div>
          )}
        </div>

        {!isActive && currentStreak > 0 && (
          <StreakWidget
            currentStreak={currentStreak}
            longestStreak={longestStreak}
            weekActivity={weekActivity}
          />
        )}

        {!isActive && (
          <div className="w-full max-w-lg space-y-8">
            {/* Microphone test + device selector — generous padding */}
            <Card className="p-6 space-y-4">
              <div className="flex items-baseline justify-between gap-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-stone">Microphone</p>
                {micTestStatus === "granted" && (
                  <span className="font-mono text-[10px] uppercase tracking-wider text-coral flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-coral" /> Working
                  </span>
                )}
                {micTestStatus === "denied" && (
                  <span className="font-mono text-[10px] uppercase tracking-wider text-error flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-error" /> Blocked
                  </span>
                )}
              </div>
              {micDevices.length > 1 && (
                <select
                  value={selectedMicId}
                  onChange={(e) => setSelectedMicId(e.target.value)}
                  className="w-full rounded-[var(--radius-sm)] bg-bone border border-line text-coffee text-sm px-3 py-2.5 focus:outline-none focus:border-coral focus:ring-2 focus:ring-coral/20 min-h-[44px]"
                >
                  <option value="">Default microphone</option>
                  {micDevices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Microphone ${d.deviceId.slice(0, 6)}`}
                    </option>
                  ))}
                </select>
              )}
              <Button
                variant="secondary"
                size="md"
                fullWidth
                onClick={testMicrophone}
                disabled={micTestStatus === "testing"}
                loading={micTestStatus === "testing"}
              >
                {micTestStatus === "testing" ? "Testing…" : "Test microphone"}
              </Button>
              {micTestMessage && (
                <p className={`text-xs leading-relaxed break-words ${micTestStatus === "granted" ? "text-coral" : micTestStatus === "denied" ? "text-error" : "text-stone"}`}>
                  {micTestMessage}
                </p>
              )}
            </Card>

            {/* Scenario picker — clearer hierarchy via icon medallion + hover */}
            <div className="space-y-4">
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-stone text-center">Choose a scenario</p>
              <div className="space-y-3">
                {SCENARIOS.map((s) => {
                  const active = selectedScenario === s.key;
                  return (
                    <button
                      key={s.key}
                      onClick={() => setSelectedScenario(s.key)}
                      className={`group relative w-full text-left p-5 pl-6 rounded-[var(--radius-lg)] border transition-all duration-200 active:scale-[0.99] focus:outline-none min-h-[88px] ${
                        active
                          ? "bg-coral-tint border-line border-l-[3px] border-l-coral shadow-lg shadow-coral/15 dark:bg-cream"
                          : "bg-cream border-line-strong hover:border-coral hover:shadow-md hover:shadow-coral/10 hover:-translate-y-px"
                      }`}
                    >
                      <div className="flex items-center gap-4">
                        {/* Icon medallion — always coral, white SVG icon inside */}
                        <span
                          className={`shrink-0 w-12 h-12 rounded-full flex items-center justify-center text-bone transition-colors duration-200 ${
                            active ? "bg-coral-strong" : "bg-coral group-hover:bg-coral-strong"
                          }`}
                          aria-hidden
                        >
                          <ScenarioIcon scenarioKey={s.key} className="w-6 h-6" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p
                            className={`font-display text-[1.15rem] leading-tight transition-colors ${
                              active ? "text-coral" : "text-coffee"
                            }`}
                          >
                            {s.label}
                          </p>
                          <p className="text-[13px] text-stone mt-1 leading-snug break-words font-sans">{s.description}</p>
                        </div>
                        <span
                          className={`shrink-0 w-6 h-6 rounded-full flex items-center justify-center border transition-all ${
                            active
                              ? "bg-coral border-coral text-bone"
                              : "bg-transparent border-line-strong text-transparent group-hover:border-coral/60"
                          }`}
                          aria-hidden
                        >
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                          </svg>
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <AnimatePresence>
              {selectedScenario && (
                <motion.div
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 8 }}
                  transition={{ duration: 0.22 }}
                  className="pt-1"
                >
                  <Button size="lg" fullWidth onClick={() => startSession()}>
                    Start training
                  </Button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        {/* Active-session controls */}
        {isActive && (
          <div className="flex flex-col items-center gap-4">
            {sessionState === "ai-speaking" && (
              <div className="flex items-end gap-6">
                <div className="flex flex-col items-center gap-1.5">
                  <button
                    onClick={interruptAi}
                    onTouchEnd={(e) => { e.preventDefault(); interruptAi(); }}
                    aria-label="Stop Aria"
                    className="w-16 h-16 rounded-full flex items-center justify-center bg-error text-bone shadow-lg shadow-error/25 transition-all duration-150 active:scale-95 focus:outline-none focus:ring-2 focus:ring-error focus:ring-offset-2 focus:ring-offset-bone select-none"
                  >
                    <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
                  </button>
                  <span className="font-mono text-[10px] uppercase tracking-widest text-stone">Stop</span>
                </div>
                <div className="flex flex-col items-center gap-1.5">
                  <button
                    onPointerDown={handleBargeInStart}
                    onPointerUp={handleBargeInEnd}
                    onPointerLeave={handleBargeInEnd}
                    onTouchStart={(e) => { e.preventDefault(); handleBargeInStart(); }}
                    onTouchEnd={(e) => { e.preventDefault(); handleBargeInEnd(); }}
                    aria-label="Hold to speak"
                    className="w-16 h-16 rounded-full flex items-center justify-center bg-coral text-bone shadow-lg shadow-coral/25 transition-all duration-150 active:scale-95 focus:outline-none focus:ring-2 focus:ring-coral focus:ring-offset-2 focus:ring-offset-bone select-none"
                  >
                    <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
                    </svg>
                  </button>
                  <span className="font-mono text-[10px] uppercase tracking-widest text-stone">Hold to speak</span>
                </div>
              </div>
            )}
            {sessionState === "listening" && (
              <div className="flex flex-col items-center gap-1.5">
                <button
                  onPointerDown={handleBargeInStart}
                  onPointerUp={handleBargeInEnd}
                  onPointerLeave={handleBargeInEnd}
                  onTouchStart={(e) => { e.preventDefault(); handleBargeInStart(); }}
                  onTouchEnd={(e) => { e.preventDefault(); handleBargeInEnd(); }}
                  aria-label="Hold to speak"
                  className="w-20 h-20 rounded-full flex items-center justify-center bg-coral text-bone shadow-xl shadow-coral/30 transition-all duration-150 active:scale-95 focus:outline-none focus:ring-2 focus:ring-coral focus:ring-offset-2 focus:ring-offset-bone select-none"
                >
                  <svg className="w-7 h-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
                  </svg>
                </button>
                <span className="font-mono text-[10px] uppercase tracking-widest text-stone">Hold to interrupt</span>
              </div>
            )}
            <p className="text-stone text-xs select-none">
              {sessionState === "ai-speaking" ? "Stop Aria, or hold to speak over her" :
               sessionState === "listening" ? "Speak naturally — pause when done" :
               sessionState === "connecting"
                 ? (connectingExtended ? "Almost ready… this can take a few seconds" : "Aria is warming up…")
                 : ""}
            </p>
            <Button variant="outline" size="md" onClick={() => stopSession()}>End session</Button>
          </div>
        )}

        {sessionState === "error" && (
          <p className="text-xs text-error px-4 break-words max-w-md">{statusText}</p>
        )}
      </div>

      {/* Audio-paused-by-browser prompt */}
      <AnimatePresence>
        {showAudioPrompt && (
          <motion.div
            initial={{ opacity: 0, y: -16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -16 }}
            transition={{ duration: 0.22 }}
            className="fixed top-3 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 px-4 py-2 rounded-[var(--radius-md)] bg-cream border border-amber/60 shadow-lg max-w-sm"
          >
            <svg className="w-4 h-4 text-amber shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.536 8.464a5 5 0 010 7.072M12 9.75v4.5m0 0a2.25 2.25 0 100-4.5 2.25 2.25 0 000 4.5z" />
            </svg>
            <span className="text-sm font-sans text-coffee whitespace-nowrap">Audio paused</span>
            <button
              onClick={handleResumeAudio}
              className="ml-1 px-3 py-1.5 rounded-[var(--radius-sm)] bg-coffee text-bone text-xs font-bold hover:opacity-90 active:scale-95 transition-all min-h-[32px]"
            >
              Tap to resume
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Feedback rail (desktop) + FAB sheet (mobile) */}
      {isActive && (
        <>
          <motion.div
            initial={{ x: 24, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            transition={{ duration: 0.3, ease: "easeOut" }}
            className="hidden md:flex relative z-10 w-80 xl:w-96 flex-col border-l border-line bg-cream"
          >
            {feedbackPanel}
          </motion.div>

          <button
            onClick={() => setShowMobileFeedback(true)}
            aria-label="Open session feedback"
            className="md:hidden fixed bottom-5 right-5 z-30 w-14 h-14 rounded-full bg-coffee text-bone shadow-lg shadow-coffee/30 flex items-center justify-center active:scale-95 transition-transform"
          >
            <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 002.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192" />
            </svg>
            {corrections.length > 0 && (
              <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-coral text-bone text-[11px] font-mono font-bold flex items-center justify-center">
                {corrections.length}
              </span>
            )}
          </button>

          <AnimatePresence>
            {showMobileFeedback && (
              <motion.div
                className="md:hidden fixed inset-0 z-40 flex flex-col"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
              >
                <motion.div
                  className="flex-1 bg-coffee/40 backdrop-blur-sm"
                  onClick={() => setShowMobileFeedback(false)}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                />
                <motion.div
                  className="bg-cream border-t border-line rounded-t-[var(--radius-lg)] flex flex-col max-h-[75vh]"
                  initial={{ y: "100%" }}
                  animate={{ y: 0 }}
                  exit={{ y: "100%" }}
                  transition={{ type: "spring", stiffness: 300, damping: 30 }}
                >
                  {feedbackPanel}
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>
        </>
      )}

      {/* Mobile bottom nav — only shown when not in a live session, since active session has its own controls */}
      {!isActive && (
        <BottomNav
          active="session"
          onChange={(next) => {
            if (next === "progress" || next === "memory") {
              setScreen("dashboard");
            }
          }}
        />
      )}
    </div>
  );
}

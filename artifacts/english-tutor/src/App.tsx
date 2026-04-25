import { useEffect, useRef, useState, useCallback } from "react";
import Dashboard from "./Dashboard";
import { StreakWidget, MilestoneToast, MILESTONES } from "./components/StreakWidget";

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
  icon: string;
};

const SCENARIOS: Scenario[] = [
  {
    key: "job_interview",
    label: "Job Interview",
    description: "Practice answering tough interview questions with a strict hiring manager",
    icon: "💼",
  },
  {
    key: "restaurant",
    label: "Ordering at a Restaurant",
    description: "Order your meal, ask about specials, and navigate a real dining experience",
    icon: "🍽️",
  },
  {
    key: "casual_chat",
    label: "Casual Chat",
    description: "Have a relaxed, free-flowing conversation on any topic you like",
    icon: "💬",
  },
];

const WS_PATH = "/api/ws/gemini-live";

function getApiBase(): string {
  return `${window.location.protocol}//${window.location.host}`;
}

function getWsUrl(scenario: string, token: string, vadThreshold?: number): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const params = new URLSearchParams({ scenario, token });
  if (vadThreshold !== undefined) {
    params.set("vadThreshold", vadThreshold.toFixed(2));
  }
  return `${proto}//${window.location.host}${WS_PATH}?${params.toString()}`;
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
    <div className="animate-fade-slide-in bg-white/5 rounded-xl border border-white/10 p-4 space-y-2.5 backdrop-blur-sm">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 text-red-400 font-bold text-base leading-none shrink-0">✗</span>
        <p className="text-red-300/90 text-sm leading-snug">{correction.original}</p>
      </div>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 text-emerald-400 font-bold text-base leading-none shrink-0">✓</span>
        <p className="text-emerald-300 text-sm font-medium leading-snug">{correction.corrected}</p>
      </div>
      <span className="inline-block px-2.5 py-0.5 rounded-full text-xs bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-medium">
        {correction.mistakeType}
      </span>
    </div>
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

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 relative overflow-hidden px-4">
      {/* Background glows */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl" />
        <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-violet-600/10 rounded-full blur-3xl" />
      </div>

      <div className="relative z-10 w-full max-w-sm">
        {/* Logo / title */}
        <div className="text-center mb-8 space-y-2">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-xl shadow-indigo-900/50 mb-4">
            <svg className="w-7 h-7 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
            </svg>
          </div>
          <h1 className="text-3xl font-bold text-white tracking-tight">AI English Tutor</h1>
          <p className="text-indigo-300/80 text-sm">Real-time voice coaching powered by Gemini</p>
        </div>

        {/* Card */}
        <div className="bg-white/5 border border-white/10 rounded-2xl p-7 backdrop-blur-sm shadow-2xl">
          {/* Tab toggle */}
          <div className="flex rounded-xl bg-black/20 p-1 mb-6">
            {(["login", "signup"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => { setMode(m); setError(""); }}
                className={`flex-1 py-2 rounded-lg text-sm font-semibold transition-all duration-200 ${
                  mode === m
                    ? "bg-indigo-600 text-white shadow-md"
                    : "text-white/50 hover:text-white/80"
                }`}
              >
                {m === "login" ? "Log In" : "Sign Up"}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-indigo-300/80 uppercase tracking-wide">Username</label>
              <input
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="your_username"
                required
                className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white placeholder-white/25 text-sm focus:outline-none focus:border-indigo-500/60 focus:ring-1 focus:ring-indigo-500/30 transition-all"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-indigo-300/80 uppercase tracking-wide">Password</label>
              <input
                type="password"
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
                className="w-full px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-white placeholder-white/25 text-sm focus:outline-none focus:border-indigo-500/60 focus:ring-1 focus:ring-indigo-500/30 transition-all"
              />
              {mode === "signup" && (
                <p className="text-xs text-white/30">At least 6 characters</p>
              )}
            </div>

            {error && (
              <div className="px-4 py-2.5 rounded-xl bg-red-500/10 border border-red-500/25 text-red-300 text-sm animate-fade-slide-in">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-600/50 text-white font-semibold rounded-xl shadow-lg shadow-indigo-900/40 transition-all duration-200 active:scale-[0.98] focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:ring-offset-2 focus:ring-offset-transparent flex items-center justify-center gap-2"
            >
              {loading ? (
                <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              ) : (
                mode === "login" ? "Log In" : "Create Account"
              )}
            </button>
          </form>
        </div>

        <p className="text-center text-white/25 text-xs mt-5">
          {mode === "login" ? "Don't have an account?" : "Already have an account?"}{" "}
          <button
            type="button"
            onClick={() => { setMode(mode === "login" ? "signup" : "login"); setError(""); }}
            className="text-indigo-400 hover:text-indigo-300 font-medium transition-colors"
          >
            {mode === "login" ? "Sign up" : "Log in"}
          </button>
        </p>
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
        setStatusText("Coach Aria is greeting you...");
      } else if (type === "audio") {
        enqueueAiAudio(msg.data as string, msg.mimeType as string | undefined);
      } else if (type === "turnComplete") {
        setCorrectionPrompt(null);
        nextPlayTimeRef.current = 0;
        isFirstChunkOfTurnRef.current = true;
        // Ensure AudioContext is running so the mic analyser works immediately
        if (audioCtxRef.current?.state === "suspended") {
          audioCtxRef.current.resume().catch(() => {});
        }
        if (activeSourcesRef.current.size === 0) {
          isAiSpeakingRef.current = false;
          if (isMicActiveRef.current) {
            setSessionState("listening");
            setStatusText("Speak naturally — pause when done");
          }
        } else {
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
      } else if (type === "error") {
        stopSession({ message: `Error: ${msg.message as string}` });
      }
    },
    [enqueueAiAudio, stopSession, fluencySignalsRef]
  );

  const startSession = useCallback(async (scenarioOverride?: string) => {
    if (!token) return;
    try {
      fluencySignalsRef.current = { pauseMs: [], wordCounts: [], longWordCounts: [], lastActivityEndMs: null };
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
      const SILENCE_FRAMES_TO_END = 18; // ~900ms of silence before activityEnd (~50ms/frame)
      const MIN_SPEECH_FRAMES = 6;      // user must speak ≥ ~300ms before activityEnd can fire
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
      <div className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 relative overflow-hidden px-4">
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute top-1/4 left-1/3 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl" />
          <div className="absolute bottom-1/4 right-1/3 w-96 h-96 bg-violet-600/10 rounded-full blur-3xl" />
        </div>

        <div className="relative z-10 w-full max-w-md text-center space-y-8">
          <div className="space-y-4">
            <div className="mx-auto w-24 h-24 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-2xl shadow-indigo-900/60">
              <svg className="w-12 h-12 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
              </svg>
            </div>
            <div>
              <p className="text-indigo-400 text-sm font-medium uppercase tracking-widest mb-2">Meet your coach</p>
              <h1 className="text-4xl font-bold text-white tracking-tight">Coach Aria</h1>
              <p className="text-indigo-300/80 text-lg mt-2">Your personal AI English tutor</p>
            </div>
          </div>

          <div className="bg-white/5 border border-white/10 rounded-2xl p-6 backdrop-blur-sm text-left space-y-4">
            <p className="text-white/80 text-sm leading-relaxed">
              Before we start, Aria will ask you <strong className="text-white">3 short questions</strong> to understand your current level. This takes about 2 minutes.
            </p>
            <ul className="space-y-2.5">
              {[
                "Tell me about yourself",
                "What do you do every day?",
                "What is your goal for learning English?",
              ].map((q, i) => (
                <li key={i} className="flex items-center gap-3">
                  <span className="w-6 h-6 rounded-full bg-indigo-500/25 border border-indigo-400/40 text-indigo-300 text-xs font-bold flex items-center justify-center shrink-0">
                    {i + 1}
                  </span>
                  <span className="text-white/70 text-sm">"{q}"</span>
                </li>
              ))}
            </ul>
            <p className="text-white/40 text-xs">
              Aria will assess your fluency and personalise your learning path.
            </p>
          </div>

          <button
            onClick={() => {
              setOnboardingStep("assessment");
              startSession("onboarding");
            }}
            className="w-full py-4 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-full shadow-lg shadow-indigo-900/50 transition-all duration-200 active:scale-95 focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:ring-offset-2 focus:ring-offset-slate-900"
          >
            Start Assessment
          </button>

          <button
            onClick={handleLogout}
            className="text-white/30 hover:text-white/60 text-xs transition-colors"
          >
            Log out
          </button>
        </div>
      </div>
    );
  }

  // ── Onboarding: Assessment ──
  if (screen === "onboarding" && onboardingStep === "assessment") {
    const assessmentPulse = sessionState === "ai-speaking" ? 1.15 : 1 + micVolume * 0.35;
    const assessmentActive = sessionState !== "idle" && sessionState !== "error";
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 relative overflow-hidden px-4">
        {vadWarning && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 animate-fade-slide-in">
            <div className="flex items-center gap-3 px-5 py-3 rounded-2xl bg-gradient-to-r from-amber-600/90 to-yellow-600/90 border border-amber-400/50 shadow-2xl shadow-amber-900/40 backdrop-blur-sm max-w-sm">
              <span className="text-xl leading-none">🎙️</span>
              <p className="text-white font-semibold text-sm leading-snug flex-1">
                Microphone issue detected — your audio is still being sent. Try speaking again or check your mic if problems continue.
              </p>
              <button
                onClick={() => setVadWarning(false)}
                className="text-white/70 hover:text-white transition-colors shrink-0"
                aria-label="Dismiss microphone warning"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>
        )}
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute top-1/4 left-1/3 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl" />
          <div className="absolute bottom-1/4 right-1/3 w-96 h-96 bg-violet-600/10 rounded-full blur-3xl" />
        </div>

        <div className="relative z-10 flex flex-col items-center gap-8 text-center">
          <div className="space-y-1">
            <p className="text-indigo-400 text-xs font-medium uppercase tracking-widest">Fluency Assessment</p>
            <h2 className="text-2xl font-bold text-white">Coach Aria is listening</h2>
          </div>

          <div className="relative flex items-center justify-center w-48 h-48">
            {assessmentActive && [0, 1, 2].map((i) => (
              <div
                key={i}
                className="absolute rounded-full border border-indigo-400/30"
                style={{
                  width: `${100 + i * 24}px`,
                  height: `${100 + i * 24}px`,
                  animation: `ping ${1.2 + i * 0.4}s cubic-bezier(0, 0, 0.2, 1) infinite`,
                  animationDelay: `${i * 0.2}s`,
                  opacity: 0.4 - i * 0.1,
                }}
              />
            ))}
            <div
              className="relative flex items-center justify-center w-28 h-28"
              style={{ transform: `scale(${assessmentPulse})`, transition: "transform 0.08s ease-out" }}
            >
              <div className={`w-full h-full rounded-full flex items-center justify-center shadow-2xl ${
                sessionState === "ai-speaking" ? "bg-gradient-to-br from-violet-500 to-indigo-600"
                : sessionState === "listening" ? "bg-gradient-to-br from-emerald-500 to-teal-600"
                : sessionState === "connecting" ? "bg-gradient-to-br from-amber-500 to-orange-600"
                : "bg-gradient-to-br from-slate-600 to-slate-700"
              }`}>
                {sessionState === "connecting" && (
                  <div className="w-8 h-8 border-2 border-white border-t-transparent rounded-full animate-spin" />
                )}
                {sessionState === "listening" && (
                  <svg className="w-12 h-12 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
                  </svg>
                )}
                {sessionState === "ai-speaking" && (
                  <div className="flex gap-1 items-end h-8">
                    {[0, 1, 2, 3, 4].map((i) => (
                      <div key={i} className="w-1.5 bg-white rounded-full"
                        style={{ animation: "wave 1s ease-in-out infinite", animationDelay: `${i * 0.1}s`, height: "100%" }}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-indigo-200 text-sm min-h-[1.5rem]">{statusText}</p>
            {assessmentActive && (
              <div className="flex gap-1 items-center justify-center h-5">
                {Array.from({ length: 16 }).map((_, i) => (
                  <div key={i} className="w-0.5 rounded-full bg-indigo-400"
                    style={{ height: `${4 + micVolume * 16}px`, opacity: 0.4 + micVolume * 0.6, transition: "height 0.08s ease-out" }}
                  />
                ))}
              </div>
            )}
          </div>

          {sessionState === "ai-speaking" && (
            <button
              onClick={interruptAi}
              className="w-14 h-14 rounded-full bg-rose-600 hover:bg-rose-500 flex items-center justify-center shadow-xl transition-all active:scale-95"
            >
              <svg className="w-6 h-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5.25 7.5A2.25 2.25 0 017.5 5.25h9a2.25 2.25 0 012.25 2.25v9a2.25 2.25 0 01-2.25 2.25h-9a2.25 2.25 0 01-2.25-2.25v-9z" />
              </svg>
            </button>
          )}

          <p className="text-white/30 text-xs">
            {sessionState === "ai-speaking" ? "Tap to interrupt" : sessionState === "listening" ? "Speak naturally — pause when done" : ""}
          </p>

          {(showSkipButton || sessionState === "error") && (
            <div className="flex flex-col items-center gap-2 mt-2">
              {showSkipButton && sessionState !== "error" && (
                <p className="text-white/40 text-xs">Taking longer than expected?</p>
              )}
              <button
                onClick={skipAssessment}
                className="px-5 py-2 rounded-full bg-white/10 hover:bg-white/20 text-white/70 hover:text-white text-sm font-medium transition-all active:scale-95 border border-white/10"
              >
                Skip Assessment
              </button>
            </div>
          )}
        </div>
        <style>{`
          @keyframes wave { 0%, 100% { transform: scaleY(0.3); } 50% { transform: scaleY(1); } }
          @keyframes ping { 0% { transform: scale(1); opacity: 0.4; } 75%, 100% { transform: scale(1.3); opacity: 0; } }
        `}</style>
      </div>
    );
  }

  // ── Onboarding: Result ──
  if (screen === "onboarding" && onboardingStep === "result") {
    const level = assessmentResult?.level ?? 5;
    const message = assessmentResult?.message ?? "You're ready to start learning!";
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 relative overflow-hidden px-4">
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute top-1/4 left-1/3 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl" />
          <div className="absolute bottom-1/4 right-1/3 w-96 h-96 bg-violet-600/10 rounded-full blur-3xl" />
        </div>

        <div className="relative z-10 w-full max-w-sm text-center space-y-8">
          <div className="space-y-2">
            <p className="text-indigo-400 text-sm font-medium uppercase tracking-widest">
              {assessmentSkipped ? "Starting Level Set" : "Assessment Complete"}
            </p>
            <h1 className="text-3xl font-bold text-white">Your Starting Level</h1>
            {assessmentSkipped && (
              <p className="text-white/50 text-sm">Don't worry — Aria will fine-tune this as you practice.</p>
            )}
          </div>

          <div className="relative mx-auto w-40 h-40">
            <div className="w-full h-full rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 flex flex-col items-center justify-center shadow-2xl shadow-indigo-900/60">
              <span className="text-6xl font-extrabold text-white leading-none">{level}</span>
              <span className="text-indigo-200/80 text-base font-medium">/ 10</span>
            </div>
            <div className="absolute inset-0 rounded-full border-2 border-indigo-400/30 animate-ping" style={{ animationDuration: "2s" }} />
          </div>

          <div className="bg-white/5 border border-white/10 rounded-2xl p-5 backdrop-blur-sm">
            <p className="text-white text-base leading-relaxed">{message}</p>
          </div>

          <div className="space-y-4">
            <div className="flex justify-center gap-1">
              {Array.from({ length: 10 }).map((_, i) => (
                <div
                  key={i}
                  className={`h-2 flex-1 rounded-full transition-all ${i < level ? "bg-indigo-500" : "bg-white/10"}`}
                />
              ))}
            </div>
            <p className="text-white/40 text-xs">
              {level <= 3 ? "Beginner" : level <= 5 ? "Elementary" : level <= 7 ? "Intermediate" : level <= 9 ? "Advanced" : "Near-Native"}
            </p>
          </div>

          <button
            onClick={() => {
              setScreen("app");
              setOnboardingStep("welcome");
              setAssessmentResult(null);
              setAssessmentSkipped(false);
            }}
            className="w-full py-4 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-full shadow-lg shadow-indigo-900/50 transition-all duration-200 active:scale-95 focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:ring-offset-2 focus:ring-offset-slate-900"
          >
            Start Learning
          </button>
        </div>
      </div>
    );
  }

  const isActive = sessionState !== "idle";
  const pulseScale = isActive ? (sessionState === "ai-speaking" ? 1.15 : 1 + micVolume * 0.35) : 1;

  const feedbackPanel = (
    <>
      <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between shrink-0">
        <div>
          <h2 className="text-white font-semibold text-sm">Session Feedback</h2>
          <p className="text-indigo-400/70 text-xs mt-0.5">Grammar corrections in real-time</p>
        </div>
        <div className="flex items-center gap-2">
          {corrections.length > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-indigo-500/25 text-indigo-300 text-xs font-semibold border border-indigo-500/30">
              {corrections.length}
            </span>
          )}
          <button
            onClick={() => setShowMobileFeedback(false)}
            className="md:hidden w-11 h-11 flex items-center justify-center rounded-full bg-white/10 text-white/60"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>
      </div>

      {correctionPrompt && (
        <div className="mx-3 mt-3 px-4 py-3 rounded-xl bg-amber-500/15 border border-amber-400/40 animate-fade-slide-in">
          <p className="text-amber-300 text-xs font-semibold uppercase tracking-wide mb-1.5">Repeat after me</p>
          <p className="text-white text-sm font-medium leading-snug break-words">"{correctionPrompt.corrected}"</p>
          <p className="text-amber-400/60 text-xs mt-1 line-through leading-snug break-words">"{correctionPrompt.original}"</p>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {corrections.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-48 text-center gap-3">
            <div className="w-12 h-12 rounded-full bg-white/5 border border-white/10 flex items-center justify-center">
              <svg className="w-6 h-6 text-indigo-400/50" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 002.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 00-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 00.75-.75 2.25 2.25 0 00-.1-.664m-5.8 0A2.251 2.251 0 0113.5 2.25H15c1.012 0 1.867.668 2.15 1.586m-5.8 0c-.376.023-.75.05-1.124.08C9.095 4.01 8.25 4.973 8.25 6.108V8.25m0 0H4.875c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125V9.375c0-.621-.504-1.125-1.125-1.125H8.25zM6.75 12h.008v.008H6.75V12zm0 3h.008v.008H6.75V15zm0 3h.008v.008H6.75V18z" />
              </svg>
            </div>
            <div>
              <p className="text-white/40 text-sm font-medium">No corrections yet</p>
              <p className="text-white/25 text-xs mt-1">Mistakes will appear here as you practice</p>
            </div>
          </div>
        ) : (
          corrections.map((c) => <CorrectionCard key={c.id} correction={c} />)
        )}
      </div>
    </>
  );

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 relative overflow-x-hidden overflow-y-auto">
      {milestoneStreak !== null && (
        <MilestoneToast streak={milestoneStreak} onDismiss={() => setMilestoneStreak(null)} />
      )}
      {vadWarning && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 animate-fade-slide-in">
          <div className="flex items-center gap-3 px-5 py-3 rounded-2xl bg-gradient-to-r from-amber-600/90 to-yellow-600/90 border border-amber-400/50 shadow-2xl shadow-amber-900/40 backdrop-blur-sm max-w-sm">
            <span className="text-xl leading-none">🎙️</span>
            <p className="text-white font-semibold text-sm leading-snug flex-1">
              Microphone issue detected — your audio is still being sent. Try speaking again or check your mic if problems continue.
            </p>
            <button
              onClick={() => setVadWarning(false)}
              className="text-white/70 hover:text-white transition-colors shrink-0"
              aria-label="Dismiss microphone warning"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
      )}

      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute top-1/4 left-1/4 w-64 md:w-96 h-64 md:h-96 bg-indigo-600/10 rounded-full blur-3xl" />
        <div className="absolute bottom-1/4 right-1/4 w-64 md:w-96 h-64 md:h-96 bg-violet-600/10 rounded-full blur-3xl" />
      </div>

      <div className="absolute top-3 right-3 md:top-4 md:right-4 z-20 flex items-center gap-2 md:gap-3">
        {authUsername && (
          <span className="text-white/40 text-xs hidden sm:block">
            {authUsername}
          </span>
        )}
        {!isActive && (
          <button
            onClick={() => setScreen("dashboard")}
            className="px-3 py-2 md:px-3.5 md:py-1.5 rounded-full bg-indigo-600/20 hover:bg-indigo-600/40 border border-indigo-500/30 hover:border-indigo-400/50 text-indigo-300 hover:text-indigo-200 text-xs font-medium transition-all duration-200 min-h-[44px] md:min-h-0 flex items-center gap-1.5"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z" />
            </svg>
            Dashboard
          </button>
        )}
        <button
          onClick={handleLogout}
          className="px-3 py-2 md:px-3.5 md:py-1.5 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 hover:border-white/20 text-white/60 hover:text-white text-xs font-medium transition-all duration-200 min-h-[44px] md:min-h-0 flex items-center"
        >
          Log Out
        </button>
      </div>

      <div className="relative z-10 flex flex-col items-center justify-center flex-1 gap-6 md:gap-10 px-4 md:px-6 py-16 md:py-6 text-center min-w-0">
        <div className="space-y-1 md:space-y-2 max-w-full px-2">
          <h1 className="text-2xl md:text-4xl font-bold text-white tracking-tight">AI English Tutor</h1>
          <p className="text-indigo-300 text-xs md:text-sm">Real-time voice conversation powered by Gemini</p>
        </div>

        {isActive && (
          <div className="relative flex items-center justify-center w-36 h-36 md:w-52 md:h-52">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="absolute rounded-full border border-indigo-400/30"
                style={{
                  width: `${100 + i * 24}px`,
                  height: `${100 + i * 24}px`,
                  animation: `ping ${1.2 + i * 0.4}s cubic-bezier(0, 0, 0.2, 1) infinite`,
                  animationDelay: `${i * 0.2}s`,
                  opacity: 0.4 - i * 0.1,
                }}
              />
            ))}

            <div
              className="relative flex items-center justify-center w-[90px] h-[90px] md:w-[120px] md:h-[120px]"
              style={{ transform: `scale(${pulseScale})`, transition: "transform 0.08s ease-out" }}
            >
              <div className={`w-full h-full rounded-full flex items-center justify-center shadow-2xl ${
                sessionState === "ai-speaking" ? "bg-gradient-to-br from-violet-500 to-indigo-600"
                : sessionState === "listening" ? "bg-gradient-to-br from-emerald-500 to-teal-600"
                : sessionState === "connecting" ? "bg-gradient-to-br from-amber-500 to-orange-600"
                : sessionState === "error" ? "bg-gradient-to-br from-red-500 to-rose-600"
                : "bg-gradient-to-br from-slate-600 to-slate-700"
              }`}>
                {sessionState === "connecting" && (
                  <div className="w-7 h-7 md:w-8 md:h-8 border-2 border-white border-t-transparent rounded-full animate-spin" />
                )}
                {sessionState === "listening" && (
                  <svg className="w-10 h-10 md:w-12 md:h-12 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
                  </svg>
                )}
                {sessionState === "ai-speaking" && (
                  <div className="flex gap-1 items-end h-6 md:h-8">
                    {[0, 1, 2, 3, 4].map((i) => (
                      <div key={i} className="w-1.5 bg-white rounded-full"
                        style={{ animation: "wave 1s ease-in-out infinite", animationDelay: `${i * 0.1}s`, height: "100%" }}
                      />
                    ))}
                  </div>
                )}
                {sessionState === "error" && (
                  <svg className="w-10 h-10 md:w-12 md:h-12 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                  </svg>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="space-y-2 max-w-full px-2">
          <p className="text-indigo-200 text-xs md:text-sm min-h-[1.5rem] transition-all duration-300 break-words">{statusText}</p>
          {isActive && sessionState !== "error" && (
            <div className="flex gap-1 items-center justify-center h-6">
              {Array.from({ length: 20 }).map((_, i) => (
                <div key={i} className="w-0.5 rounded-full bg-indigo-400"
                  style={{ height: `${4 + micVolume * 20}px`, opacity: 0.4 + micVolume * 0.6, transition: "height 0.08s ease-out, opacity 0.08s ease-out" }}
                />
              ))}
            </div>
          )}
          {isActive && sessionState !== "error" && (
            <div className="mx-auto max-w-xs rounded-lg bg-black/40 border border-white/10 px-3 py-2 text-left font-mono text-xs leading-relaxed space-y-0.5">
              <p className="text-white/50 mb-1 uppercase tracking-widest text-[10px]">Mic Debug</p>
              <p>
                <span className="text-white/50">RMS: </span>
                <span className={micRmsDebug > 0.008 ? "text-green-400 font-bold" : "text-white/70"}>{micRmsDebug.toFixed(4)}</span>
              </p>
              <p>
                <span className="text-white/50">Threshold: </span>
                <span className="text-white/70">0.0080</span>
              </p>
              <p>
                <span className="text-white/50">Status: </span>
                <span className={micRmsDebug > 0.008 ? "text-green-400 font-bold" : "text-white/40"}>
                  {micRmsDebug > 0.008 ? "VOICE DETECTED" : "silent"}
                </span>
              </p>
              {micRmsDebug === 0 && (
                <p className="text-yellow-400/80 text-[10px] leading-tight pt-1 border-t border-white/10 mt-1">
                  RMS is 0 — if your mic is active, try opening this app in a new browser tab instead of the Replit preview pane. Nested iframes can block mic audio.
                </p>
              )}
            </div>
          )}
        </div>

        {!isActive && currentStreak > 0 && (
          <div className="px-2">
            <StreakWidget
              currentStreak={currentStreak}
              longestStreak={longestStreak}
              weekActivity={weekActivity}
            />
          </div>
        )}

        {!isActive && (
          <div className="w-full max-w-sm space-y-3 px-2">

            {/* Microphone test + device selector */}
            <div className="rounded-xl bg-white/5 border border-white/10 p-3 space-y-2">
              <p className="text-indigo-300/70 text-xs font-medium uppercase tracking-widest">Microphone</p>

              {micDevices.length > 1 && (
                <select
                  value={selectedMicId}
                  onChange={(e) => setSelectedMicId(e.target.value)}
                  className="w-full rounded-lg bg-black/30 border border-white/10 text-white text-xs px-2 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-400"
                >
                  <option value="">Default microphone</option>
                  {micDevices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Microphone ${d.deviceId.slice(0, 6)}`}
                    </option>
                  ))}
                </select>
              )}

              <button
                onClick={testMicrophone}
                disabled={micTestStatus === "testing"}
                className="w-full py-2 rounded-lg bg-indigo-700/50 hover:bg-indigo-600/60 disabled:opacity-50 text-white text-xs font-medium transition-colors"
              >
                {micTestStatus === "testing" ? "Testing…" : "Test Microphone"}
              </button>

              {micTestMessage && (
                <p className={`text-xs break-words ${micTestStatus === "granted" ? "text-green-400" : micTestStatus === "denied" ? "text-red-400" : "text-indigo-300"}`}>
                  {micTestMessage}
                </p>
              )}
            </div>

            <p className="text-indigo-300/80 text-xs font-medium uppercase tracking-widest text-center">Choose a scenario</p>
            <div className="flex flex-col gap-2.5">
              {SCENARIOS.map((s) => (
                <button
                  key={s.key}
                  onClick={() => setSelectedScenario(s.key)}
                  className={`w-full text-left px-4 py-4 md:py-3.5 rounded-xl border transition-all duration-200 active:scale-[0.98] focus:outline-none min-h-[56px] ${
                    selectedScenario === s.key
                      ? "bg-indigo-600/30 border-indigo-400/60 shadow-lg shadow-indigo-900/30"
                      : "bg-white/5 border-white/10 hover:bg-white/10 hover:border-white/20"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span className="text-xl leading-none shrink-0">{s.icon}</span>
                    <div className="min-w-0 flex-1">
                      <p className={`text-sm font-semibold leading-tight ${selectedScenario === s.key ? "text-indigo-200" : "text-white"}`}>
                        {s.label}
                      </p>
                      <p className="text-xs text-white/40 mt-0.5 leading-snug break-words">{s.description}</p>
                    </div>
                    {selectedScenario === s.key && (
                      <div className="ml-auto shrink-0 w-5 h-5 rounded-full bg-indigo-500 flex items-center justify-center">
                        <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                        </svg>
                      </div>
                    )}
                  </div>
                </button>
              ))}
            </div>

            {selectedScenario && (
              <button
                onClick={() => startSession()}
                className="w-full py-4 md:py-3.5 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-full shadow-lg shadow-indigo-900/50 transition-all duration-200 active:scale-95 focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:ring-offset-2 focus:ring-offset-slate-900 animate-fade-slide-in min-h-[48px]"
              >
                Start Training
              </button>
            )}
          </div>
        )}

        {isActive && (
          <div className="flex flex-col items-center gap-3">
            {sessionState === "ai-speaking" && (
              <div className="flex items-center gap-4">
                <div className="flex flex-col items-center gap-1">
                  <button
                    onClick={interruptAi}
                    onTouchEnd={(e) => { e.preventDefault(); interruptAi(); }}
                    className="w-14 h-14 md:w-16 md:h-16 rounded-full flex items-center justify-center shadow-xl transition-all duration-150 active:scale-95 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-slate-900 select-none bg-rose-600 hover:bg-rose-500 ring-rose-400"
                  >
                    <svg className="w-6 h-6 md:w-7 md:h-7 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5.25 7.5A2.25 2.25 0 017.5 5.25h9a2.25 2.25 0 012.25 2.25v9a2.25 2.25 0 01-2.25 2.25h-9a2.25 2.25 0 01-2.25-2.25v-9z" />
                    </svg>
                  </button>
                  <span className="text-[10px] text-rose-400/70 select-none">Stop</span>
                </div>
                <div className="flex flex-col items-center gap-1">
                  <button
                    onPointerDown={handleBargeInStart}
                    onPointerUp={handleBargeInEnd}
                    onPointerLeave={handleBargeInEnd}
                    onTouchStart={(e) => { e.preventDefault(); handleBargeInStart(); }}
                    onTouchEnd={(e) => { e.preventDefault(); handleBargeInEnd(); }}
                    className="w-14 h-14 md:w-16 md:h-16 rounded-full flex items-center justify-center shadow-xl transition-all duration-150 active:scale-95 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-slate-900 select-none bg-teal-600 hover:bg-teal-500 ring-teal-400"
                  >
                    <svg className="w-6 h-6 md:w-7 md:h-7 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
                    </svg>
                  </button>
                  <span className="text-[10px] text-teal-400/70 select-none">Hold to speak</span>
                </div>
              </div>
            )}
            {sessionState === "listening" && (
              <button
                onPointerDown={handleBargeInStart}
                onPointerUp={handleBargeInEnd}
                onPointerLeave={handleBargeInEnd}
                onTouchStart={(e) => { e.preventDefault(); handleBargeInStart(); }}
                onTouchEnd={(e) => { e.preventDefault(); handleBargeInEnd(); }}
                className="w-16 h-16 md:w-20 md:h-20 rounded-full flex items-center justify-center shadow-xl transition-all duration-150 active:scale-95 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-slate-900 select-none bg-indigo-600 hover:bg-indigo-500 ring-indigo-400"
              >
                <svg className="w-7 h-7 md:w-8 md:h-8 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
                </svg>
              </button>
            )}
            <p className="text-xs text-indigo-300/70 select-none">
              {sessionState === "ai-speaking" ? "Stop Aria or hold to speak over her" : sessionState === "listening" ? "Speak naturally — pause when done" : "Connecting..."}
            </p>
            {sessionState === "ai-speaking" && (
              <p className="hidden md:block text-xs text-indigo-400/50 select-none">Press Space to stop</p>
            )}
            {sessionState === "listening" && (
              <p className="text-xs text-indigo-400/50 select-none">Hold mic button to jump in</p>
            )}
            <button onClick={() => stopSession()}
              className="px-8 py-4 md:py-3.5 bg-slate-700 hover:bg-slate-600 text-white font-semibold rounded-full shadow-lg transition-all duration-200 active:scale-95 focus:outline-none focus:ring-2 focus:ring-slate-400 focus:ring-offset-2 focus:ring-offset-slate-900 min-h-[48px]">
              End Session
            </button>
          </div>
        )}

        {sessionState === "error" && <p className="text-xs text-red-400/70 px-4 break-words max-w-full">{statusText}</p>}
      </div>

      {showAudioPrompt && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 px-5 py-3 rounded-full bg-amber-500/90 backdrop-blur-sm shadow-lg shadow-amber-900/40 border border-amber-400/30 animate-fade-slide-in">
          <svg className="w-4 h-4 text-amber-900 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072M12 9.75v4.5m0 0a2.25 2.25 0 100-4.5 2.25 2.25 0 000 4.5z" />
          </svg>
          <span className="text-sm font-semibold text-amber-950 whitespace-nowrap">Audio paused by browser</span>
          <button
            onClick={handleResumeAudio}
            className="ml-1 px-3 py-1 rounded-full bg-amber-950 text-amber-100 text-xs font-bold hover:bg-amber-900 active:scale-95 transition-all focus:outline-none focus:ring-2 focus:ring-amber-300"
          >
            Tap to resume
          </button>
        </div>
      )}

      {isActive && (
        <>
          <div className="hidden md:flex relative z-10 w-80 xl:w-96 flex-col border-l border-white/10 bg-black/20 backdrop-blur-sm animate-fade-slide-in">
            {feedbackPanel}
          </div>

          <button
            onClick={() => setShowMobileFeedback(true)}
            className="md:hidden fixed bottom-5 right-5 z-30 w-14 h-14 rounded-full bg-indigo-600 shadow-lg shadow-indigo-900/50 flex items-center justify-center active:scale-95 transition-transform"
          >
            <svg className="w-6 h-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 002.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 00-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 00.75-.75 2.25 2.25 0 00-.1-.664m-5.8 0A2.251 2.251 0 0113.5 2.25H15c1.012 0 1.867.668 2.15 1.586m-5.8 0c-.376.023-.75.05-1.124.08C9.095 4.01 8.25 4.973 8.25 6.108V8.25m0 0H4.875c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125V9.375c0-.621-.504-1.125-1.125-1.125H8.25zM6.75 12h.008v.008H6.75V12zm0 3h.008v.008H6.75V15zm0 3h.008v.008H6.75V18z" />
            </svg>
            {corrections.length > 0 && (
              <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-red-500 text-white text-xs font-bold flex items-center justify-center">
                {corrections.length}
              </span>
            )}
          </button>

          {showMobileFeedback && (
            <div className="md:hidden fixed inset-0 z-40 flex flex-col">
              <div className="flex-1 bg-black/40 backdrop-blur-sm" onClick={() => setShowMobileFeedback(false)} />
              <div className="bg-slate-900 border-t border-white/10 rounded-t-2xl flex flex-col max-h-[70vh] animate-slide-up">
                {feedbackPanel}
              </div>
            </div>
          )}
        </>
      )}

      <style>{`
        @keyframes wave { 0%, 100% { transform: scaleY(0.3); } 50% { transform: scaleY(1); } }
        @keyframes ping { 0% { transform: scale(1); opacity: 0.4; } 75%, 100% { transform: scale(1.3); opacity: 0; } }
      `}</style>
    </div>
  );
}

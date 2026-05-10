import { useCallback, useEffect, useRef, useState } from "react";

import { motion, AnimatePresence } from "motion/react";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { TopBanner } from "../components/ui/TopBanner";
import { UpdateAvailableBanner } from "../components/ui/UpdateAvailableBanner";
import { ThemeToggle } from "../components/ui/ThemeToggle";
import { VoiceOrb } from "../components/VoiceOrb";
import { CalibrateButton } from "../components/CalibrateButton";
import { IS_MOBILE, IS_LOW_END } from "../lib/is-ios";
import { useAudioPipeline } from "../hooks/useAudioPipeline";
import { useWebSocket } from "../hooks/useWebSocket";
import { useUpdateChecker } from "../hooks/useUpdateChecker";
import { useCalibration } from "../hooks/useCalibration";
import { useNetworkStatus } from "../hooks/useNetworkStatus";
import { useWakeLock } from "../hooks/useWakeLock";
import { getApiBase } from "../lib/api";
import { buildPayload, postDiagnostics } from "../lib/diagnostics";
import type { OnboardingStep, SessionState, TopBannerState } from "../lib/session-types";

type AssessmentScreenProps = {
  token: string;
  onComplete: () => void;
  onLogout: () => void;
};


export function AssessmentScreen({ token, onComplete, onLogout }: AssessmentScreenProps) {
  const [onboardingStep, setOnboardingStep] = useState<OnboardingStep>("welcome");
  type DimensionResult = { score: number; feedback: string };
  type AssessmentScores = {
    fluency: DimensionResult;
    vocabulary: DimensionResult;
    grammar: DimensionResult;
    confidence: DimensionResult;
  };
  const [assessmentResult, setAssessmentResult] = useState<{
    level: number;
    message: string;
    scores: AssessmentScores | null;
    strengths: string[];
    areasToImprove: string[];
  } | null>(null);
  const [assessmentSkipped, setAssessmentSkipped] = useState(false);
  const [showSkipButton, setShowSkipButton] = useState(false);
  const [assessmentLoading, setAssessmentLoading] = useState(false);

  const [sessionState, setSessionState] = useState<SessionState>("idle");
  useWakeLock(sessionState !== "idle" && sessionState !== "error");
  const [connectingExtended, setConnectingExtended] = useState(false);
  const [statusText, setStatusText] = useState("Press 'Start Training' to begin");
  const [vadWarning, setVadWarning] = useState(false);
  const vadWarningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Container ref for the mic-volume visualizer bars. The rAF loop below
  // reads audio.micVolumeRef and mutates each child <span>'s style.height
  // and style.opacity directly — bypasses React's render cycle so the bars
  // update at full 60fps instead of the ~20fps that the throttled
  // useState path produces. See CLAUDE.md §21 "Mic-bars 60fps rule".
  const micBarsRef = useRef<HTMLDivElement>(null);
  const [topBanner, setTopBanner] = useState<TopBannerState>(null);
  const topBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionLimitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const assessmentTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Holds the deferred-result timer. When `assessment_complete` arrives,
  // the WS audio chunks for Aira's closing sentence are still streaming —
  // we wait ~3.5s before stopping the session so she isn't cut off
  // mid-word. Cleared on unmount to avoid setState on an unmounted screen.
  const resultDelayRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { updateAvailable, checkVersionRef } = useUpdateChecker();
  const calibration = useCalibration();

  const [vadFallbackSuggested, setVadFallbackSuggested] = useState(false);
  const [debugTranscript, setDebugTranscript] = useState<string>("");
  const debugTranscriptRef = useRef<string>("");
  const transcriptDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const assessmentCompleteHandledRef = useRef(false);
  const [donePressedThisTurn, setDonePressedThisTurn] = useState(false);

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
      onVadFallbackNeeded: () => setVadFallbackSuggested(true),
    },
  });

  const [slowBannerHidden, setSlowBannerHidden] = useState(false);

  // Per-session telemetry counters. Reset on each startSession; drained on
  // stopSession to build the /api/diagnostics payload. endReasonRef is set
  // by whoever decides the session is over immediately before they invoke
  // stopSession.
  const errorCountRef = useRef(0);
  const endReasonRef = useRef<string>("user_end");
  const diagnosticsPostedRef = useRef(false);

  const stopSession = useCallback((showError?: { message: string }) => {
    // Telemetry — fire BEFORE stopAudio() because stopAudio closes the
    // AudioContext and nulls out related refs. Single-shot per session via
    // diagnosticsPostedRef.
    const diag = audio.diagnosticsRef.current;
    const startedAt = audio.sessionStartedAtRef.current;
    if (diag && startedAt > 0 && !diagnosticsPostedRef.current) {
      diagnosticsPostedRef.current = true;
      const payload = buildPayload({
        audio: diag,
        scenario: "onboarding",
        sessionDurationMs: Date.now() - startedAt,
        sessionCompleted: !showError,
        errorCount: errorCountRef.current,
        endReason: endReasonRef.current,
      });
      postDiagnostics(payload, token);
      audio.diagnosticsRef.current = null;
      audio.sessionStartedAtRef.current = 0;
    }

    audio.stopAudio();
    ws.close();

    if (vadWarningTimerRef.current) { clearTimeout(vadWarningTimerRef.current); vadWarningTimerRef.current = null; }
    if (sessionLimitTimerRef.current) { clearTimeout(sessionLimitTimerRef.current); sessionLimitTimerRef.current = null; }
    setVadWarning(false);
    // Reset calibration so the user re-calibrates before any next session
    // (assessment retry, or when they advance to coaching). Mirrors the
    // CoachingScreen behaviour — every session starts with a fresh measurement.
    calibration.reset();

    if (showError) {
      setSessionState("error");
      setStatusText(showError.message);
    } else {
      setSessionState("idle");
      setStatusText("Press 'Start Training' to begin");
    }
  }, [audio, ws, calibration, token]);

  const network = useNetworkStatus({
    active: sessionState !== "idle" && sessionState !== "error",
    onHardOffline: () => {
      endReasonRef.current = "network_error";
      stopSession({ message: "Network error — connection lost. Check your internet and try again." });
    },
  });

  // Reset the slow-internet dismiss latch each time the link transitions
  // back to slow, so the banner reappears on a fresh slow event.
  useEffect(() => {
    if (!network.isSlow) setSlowBannerHidden(false);
  }, [network.isSlow]);

  const submitFluencyAndCleanup = useCallback((code: number) => {
    if (code === 4401) {
      onLogout();
      return;
    }
    // Submit fluency signals silently before stopping
    const signals = audio.fluencySignalsRef.current;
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
          body: JSON.stringify({
            pauseMs: avgPauseMs,
            avgWords,
            vocabRatio,
            turnCount,
            sessionId: ws.sessionIdRef.current ?? undefined,
          }),
        }).catch(() => { /* fluency POST is best-effort */ });
      }
    }
    // Mirror coaching's guard: only treat a non-1000 close as a failure if
    // the session is still active. stopSession() sets sessionActiveRef.current
    // to false *before* ws.close() runs, so any close that follows a
    // deliberate stop (assessment_complete, user-initiated end, error UI)
    // bypasses the warning. Without this, a successful assessment finish
    // logged "Session Lost 1005" on every run because the browser default
    // ws.close() with no args is reported by the server as code 1005.
    if (code === 1000) {
      stopSession();
    } else if (audio.sessionActiveRef.current) {
      // If the browser already fired `offline`, defer to useNetworkStatus —
      // its 4.5 s timer will call stopSession with the "Network error"
      // message. Setting a generic message here would just flash and be
      // overwritten.
      if (network.offlineRef.current) return;
      errorCountRef.current++;
      endReasonRef.current = "ws_close_abnormal";
      console.warn("WebSocket Disconnected - Session Lost", code);
      const friendly = code === 1006
        ? "Lost connection — tap Try again to keep going"
        : `Disconnected (${code}) — tap Try again to keep going`;
      stopSession({ message: friendly });
    }
  }, [audio, ws, stopSession, onLogout, network.offlineRef]);

  const startSession = useCallback(async () => {
    // Trigger an immediate version probe at the moment of intent.
    checkVersionRef.current();
    // Fresh per-session telemetry counters.
    errorCountRef.current = 0;
    endReasonRef.current = "user_end";
    diagnosticsPostedRef.current = false;
    assessmentCompleteHandledRef.current = false;
    try {
      audio.resetFluencySignals();
      if (topBannerTimerRef.current) { clearTimeout(topBannerTimerRef.current); topBannerTimerRef.current = null; }
      setTopBanner(null);
      setSessionState("connecting");
      setStatusText("Connecting...");

      await audio.startAudio({});

      ws.connect({
        scenario: "onboarding",
        token,
        handlers: {
          onOpen: () => setStatusText("Setting up AI session..."),
          onReady: () => {
            setSessionState("ai-speaking");
            setStatusText("AI is speaking...");
            setDonePressedThisTurn(false);
          },
          onAudio: (data, mime) => audio.enqueueAiAudio(data, mime),
          onTurnComplete: () => {
            audio.handleTurnComplete();
            setDonePressedThisTurn(false);
            if (transcriptDebounceRef.current) { clearTimeout(transcriptDebounceRef.current); transcriptDebounceRef.current = null; }
            if (debugTranscriptRef.current) setDebugTranscript(debugTranscriptRef.current);
          },
          onGrammarCorrection: () => { /* no grammar coaching during assessment */ },
          onCorrectionPrompt: () => { /* no correction prompts during assessment */ },
          onTranscript: (text) => {
            const words = text.trim().split(/\s+/).filter(Boolean);
            const wordCount = words.length;
            const longWordCount = words.filter((w) => w.replace(/[^a-zA-Z]/g, "").length > 7).length;
            if (wordCount > 0) {
              audio.fluencySignalsRef.current.wordCounts.push(wordCount);
              audio.fluencySignalsRef.current.longWordCounts.push(longWordCount);
            }
            debugTranscriptRef.current = text;
            if (!IS_LOW_END) {
              if (transcriptDebounceRef.current) clearTimeout(transcriptDebounceRef.current);
              transcriptDebounceRef.current = setTimeout(() => setDebugTranscript(text), 300);
            }
          },
          onAssessmentComplete: (level, message, scores, strengths, areasToImprove) => {
            if (assessmentCompleteHandledRef.current) return;
            assessmentCompleteHandledRef.current = true;
            if (assessmentTimeoutRef.current) {
              clearTimeout(assessmentTimeoutRef.current);
              assessmentTimeoutRef.current = null;
            }
            setShowSkipButton(false);
            setAssessmentSkipped(false);
            setAssessmentLoading(true);
            resultDelayRef.current = setTimeout(() => {
              endReasonRef.current = "assessment_complete";
              stopSession();
              setAssessmentLoading(false);
              setAssessmentResult({ level, message, scores, strengths, areasToImprove });
              setOnboardingStep("result");
            }, 3500);
          },
          onVadError: () => {
            errorCountRef.current++;
            setVadWarning(true);
            if (vadWarningTimerRef.current) clearTimeout(vadWarningTimerRef.current);
            vadWarningTimerRef.current = setTimeout(() => setVadWarning(false), 8000);
          },
          onSessionWarning: (minutesLeft, dailyMinutesRemaining) => {
            const text = dailyMinutesRemaining != null
              ? `Session ending in ${minutesLeft} minutes. You have ${dailyMinutesRemaining} minutes of practice left today.`
              : `Session ending in ${minutesLeft} minutes`;
            setTopBanner({ message: text, tone: "warning" });
            if (topBannerTimerRef.current) clearTimeout(topBannerTimerRef.current);
            topBannerTimerRef.current = setTimeout(() => setTopBanner(null), 10000);
          },
          onSessionLimit: (message) => {
            setTopBanner({ message, tone: "warning" });
            if (topBannerTimerRef.current) { clearTimeout(topBannerTimerRef.current); topBannerTimerRef.current = null; }
            if (sessionLimitTimerRef.current) clearTimeout(sessionLimitTimerRef.current);
            sessionLimitTimerRef.current = setTimeout(() => {
              endReasonRef.current = "session_limit";
              stopSession();
              sessionLimitTimerRef.current = null;
            }, 3000);
          },
          onError: (message) => {
            errorCountRef.current++;
            endReasonRef.current = "ws_error_msg";
            setTopBanner({ message, tone: "error" });
            if (topBannerTimerRef.current) { clearTimeout(topBannerTimerRef.current); topBannerTimerRef.current = null; }
            stopSession({ message });
          },
          onWsError: (message) => {
            errorCountRef.current++;
            endReasonRef.current = "ws_error";
            stopSession({ message });
          },
          onConnectTimeout: (message) => {
            errorCountRef.current++;
            endReasonRef.current = "connect_timeout";
            stopSession({ message });
          },
          onClose: (code) => submitFluencyAndCleanup(code),
        },
      });
    } catch (err) {
      const isDomEx = err instanceof DOMException;
      const isPermission = isDomEx && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
      const isNotFound = isDomEx && err.name === "NotFoundError";
      const msg = err instanceof Error ? err.message : String(err);
      console.error("startSession failed:", err);
      errorCountRef.current++;
      endReasonRef.current = isPermission ? "mic_permission_denied" : isNotFound ? "mic_not_found" : "audio_start_error";
      stopSession({
        message: isPermission
          ? "Microphone access was denied. Allow microphone permission in your browser and try again."
          : isNotFound
          ? "No microphone found. Plug in a mic and try again."
          : `Failed to start: ${msg}`,
      });
    }
  }, [audio, ws, token, stopSession, submitFluencyAndCleanup, checkVersionRef]);

  const skipAssessment = useCallback(async () => {
    if (assessmentTimeoutRef.current) {
      clearTimeout(assessmentTimeoutRef.current);
      assessmentTimeoutRef.current = null;
    }
    setShowSkipButton(false);
    endReasonRef.current = "skip";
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
          /* retry */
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
    setAssessmentResult({ level: DEFAULT_LEVEL, message: "We've set your starting level to 5. You can always adjust it as you practice!", scores: null, strengths: [], areasToImprove: [] });
    setOnboardingStep("result");
  }, [stopSession]);


  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (resultDelayRef.current) clearTimeout(resultDelayRef.current);
      stopSession();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 60-fps mic-bars rAF loop — reads audio.micVolumeRef (unthrottled) and
  // mutates each bar's transform + opacity directly on the DOM (compositor-
  // only, no layout reflow). Smoothness comes from useAudioPipeline's
  // exponential smoothing on micVolumeRef, not CSS transitions.
  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      const container = micBarsRef.current;
      if (container) {
        const vol = audio.micVolumeRef.current;
        const bars = container.children;
        const scale = 0.18 + vol * 0.82;
        const opacity = `${0.3 + vol * 0.7}`;
        for (let i = 0; i < bars.length; i++) {
          const bar = bars[i] as HTMLElement;
          bar.style.transform = `scaleY(${scale})`;
          bar.style.opacity = opacity;
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [audio.micVolumeRef]);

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
    if (sessionState === "listening" || sessionState === "idle") {
      setDebugTranscript("");
    }
  }, [sessionState]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" && !e.repeat) {
        e.preventDefault();
        if (sessionState === "listening" && !donePressedThisTurn) {
          ws.send({ type: "user_done_speaking" });
          setDonePressedThisTurn(true);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sessionState, donePressedThisTurn, ws]);

  // 3-minute timer for the skip button during assessment
  useEffect(() => {
    if (onboardingStep === "assessment") {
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
  }, [onboardingStep]);

  const showUpdateBanner = updateAvailable && (sessionState === "idle" || sessionState === "error");

  // ── Welcome ──
  if (onboardingStep === "welcome") {
    return (
      <div className="min-h-[100svh] bg-bone text-coffee relative overflow-hidden flex flex-col">
        <UpdateAvailableBanner visible={showUpdateBanner} />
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
                Coach <em className="font-voice text-coral text-[4.25rem] sm:text-[5.25rem]">Aira</em>
              </h1>
              <p className="mt-3 text-stone text-sm sm:text-base leading-relaxed max-w-sm mx-auto">
                Your personal English coach. Warm, patient, and listening — always.
              </p>
            </header>

            <Card className="p-6 shadow-lg shadow-coral/[0.05] space-y-5">
              <p className="text-coffee text-[15px] leading-relaxed">
                Aira will ask you <span className="font-semibold">3 short questions</span> to understand where you are. About <span className="font-mono">2 min</span>.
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

            <Card className="p-6 space-y-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-stone">Mic calibration</p>
              <CalibrateButton fullWidth />
            </Card>

            <div className="space-y-2">
              <Button
                size="lg"
                fullWidth
                disabled={!calibration.isCalibrated}
                onClick={() => {
                  setOnboardingStep("assessment");
                  startSession();
                }}
              >
                Start assessment
              </Button>
              {!calibration.isCalibrated && (
                <p className="text-stone text-xs text-center font-sans">
                  Calibrate your mic above first — Aira needs to know what your room sounds like.
                </p>
              )}
            </div>

            <div className="text-center">
              <button
                onClick={onLogout}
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

  // ── Assessment ──
  if (onboardingStep === "assessment") {
    return (
      <div className="min-h-[100svh] bg-bone text-coffee relative overflow-hidden flex flex-col">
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
        <TopBanner
          message={vadFallbackSuggested ? "Your environment seems noisy — try using headphones or hold the spacebar while speaking for best results." : null}
          tone="warning"
          onDismiss={() => setVadFallbackSuggested(false)}
        />
        <TopBanner
          message={network.isSlow && !slowBannerHidden ? "Slow internet — expect some errors and lags." : null}
          tone="warning"
          onDismiss={() => setSlowBannerHidden(true)}
        />

        <div className="absolute top-4 right-4 z-20"><ThemeToggle /></div>

        <div className="relative z-10 flex-1 flex flex-col items-center justify-center text-center gap-10 px-5 py-10">
          {assessmentLoading ? (
            <>
              <div className="space-y-2">
                <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-stone">Fluency assessment</p>
                <h2 className="font-voice text-3xl sm:text-4xl text-coffee">Analyzing your results…</h2>
              </div>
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
            </>
          ) : (
            <>
              <div className="space-y-2">
                <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-stone">Fluency assessment</p>
                <h2 className="font-voice text-3xl sm:text-4xl text-coffee">
                  {sessionState === "listening" ? "I'm listening." :
                   sessionState === "ai-speaking" ? "Take your time…" :
                   sessionState === "connecting"
                     ? (connectingExtended ? "Almost ready… this can take a few seconds" : "Aira is warming up…")
                     :
                   "Coach Aira is listening"}
                </h2>
              </div>

              <div className="flex items-center justify-center gap-2 px-4 py-2 rounded-full bg-coral/10 border border-coral/20">
                <svg className="w-4 h-4 text-coral shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
                </svg>
                <p className="text-coral font-semibold text-xs">
                  If Aira doesn&apos;t respond, just say <span className="font-bold">&quot;hello&quot;</span> to continue
                </p>
              </div>

              <VoiceOrb state={sessionState} micVolume={audio.micVolume} aiAnalyserRef={audio.aiAnalyserRef} aiAudioLevelRef={audio.aiAudioLevelRef} getAiAudioLevel={audio.getAiAudioLevel} size={220} lowEnd={IS_LOW_END} />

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
                  <div ref={micBarsRef} className="flex gap-[3px] items-center justify-center h-[22px]">
                    {Array.from({ length: IS_LOW_END ? 8 : IS_MOBILE ? 16 : 24 }).map((_, i) => (
                      <span
                        key={i}
                        className="w-[2px] rounded-full bg-coral/70"
                        style={{ height: 22, transformOrigin: "center" }}
                      />
                    ))}
                  </div>
                )}
                <AnimatePresence>
                  {debugTranscript && (
                    <motion.div
                      key="debug-transcript"
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.2 }}
                      className="mt-2 px-4 py-2 rounded-[var(--radius-md)] bg-cream/80 border border-line max-w-sm mx-auto"
                    >
                      <p className="font-mono text-[9px] uppercase tracking-widest text-stone mb-0.5">You said</p>
                      <p className="font-voice text-coffee text-sm leading-snug break-words">{debugTranscript}</p>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {sessionState === "listening" && (
                <div className="flex flex-col items-center gap-1.5 max-w-sm w-full">
                  <p className="text-stone text-xs select-none">
                    Done speaking? Tap or press <kbd className="px-1.5 py-0.5 rounded bg-cream border border-line text-coffee font-mono text-[10px]">Enter ↵</kbd>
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
            </>
          )}
        </div>

      </div>
    );
  }

  // ── Result ──
  const level = assessmentResult?.level ?? 5;
  const message = assessmentResult?.message ?? "You're ready to start learning!";
  const scores = assessmentResult?.scores ?? null;
  const strengths = assessmentResult?.strengths ?? [];
  const areasToImprove = assessmentResult?.areasToImprove ?? [];
  const levelLabel =
    level <= 3 ? "Beginner" :
    level <= 5 ? "Elementary" :
    level <= 7 ? "Intermediate" :
    level <= 9 ? "Advanced" :
    "Near-Native";

  const bandNames: Record<string, string[]> = {
    fluency:    ["Minimal", "Minimal", "Limited", "Limited", "Moderate", "Moderate", "Good", "Good", "Fluent", "Fluent"],
    vocabulary: ["Survival", "Survival", "Basic", "Basic", "Adequate", "Adequate", "Varied", "Varied", "Rich", "Rich"],
    grammar:    ["Fragmented", "Fragmented", "Developing", "Developing", "Functional", "Functional", "Competent", "Competent", "Accurate", "Accurate"],
    confidence: ["Hesitant", "Hesitant", "Nervous", "Nervous", "Willing", "Willing", "Comfortable", "Comfortable", "Confident", "Confident"],
  };

  const dimensions: Array<{ key: keyof NonNullable<typeof scores>; label: string; color: string }> = [
    { key: "fluency", label: "Fluency", color: "bg-coral" },
    { key: "vocabulary", label: "Vocabulary", color: "bg-amber-400" },
    { key: "grammar", label: "Grammar", color: "bg-emerald-400" },
    { key: "confidence", label: "Confidence", color: "bg-sky-400" },
  ];

  return (
    <div className="min-h-[100svh] bg-bone text-coffee relative overflow-hidden flex flex-col">
      <UpdateAvailableBanner visible={showUpdateBanner} />
      <div className="absolute top-4 right-4 z-20"><ThemeToggle /></div>

      <div className="relative z-10 flex-1 flex items-center justify-center px-5 py-12">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: "easeOut" }}
          className="w-full max-w-[440px] text-center space-y-8"
        >
          <header className="space-y-2">
            <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-stone">
              {assessmentSkipped ? "Starting level set" : "Assessment complete"}
            </p>
            <h1 className="font-display text-3xl text-coffee">
              Your starting level
            </h1>
            {assessmentSkipped && (
              <p className="text-stone text-sm pt-1">Aira will fine-tune this as you practice.</p>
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

          {scores && (
            <Card className="p-5 space-y-4 text-left">
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-stone text-center">
                Detailed breakdown
              </p>
              {dimensions.map(({ key, label, color }, idx) => {
                const dim = scores[key];
                const band = bandNames[key]?.[Math.min(Math.max(dim.score - 1, 0), 9)] ?? "";
                return (
                  <motion.div
                    key={key}
                    initial={{ opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: 0.6 + idx * 0.1 }}
                    className="space-y-1.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-coffee">
                        <span className="font-semibold">{label}</span>
                        {band && <span className="text-stone text-xs ml-1.5">· {band}</span>}
                      </span>
                      <span className="font-mono text-sm text-stone">{dim.score}/10</span>
                    </div>
                    <div className="h-2 rounded-full bg-line overflow-hidden">
                      <motion.div
                        initial={{ width: 0 }}
                        animate={{ width: `${dim.score * 10}%` }}
                        transition={{ delay: 0.7 + idx * 0.1, duration: 0.5, ease: "easeOut" }}
                        className={`h-full rounded-full ${color}`}
                      />
                    </div>
                    <p className="text-stone text-xs leading-relaxed">{dim.feedback}</p>
                  </motion.div>
                );
              })}
            </Card>
          )}

          {strengths.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 1.1 }}
            >
              <Card className="p-5 text-left border-emerald-200 bg-emerald-50/40 dark:bg-emerald-950/20 dark:border-emerald-800/40">
                <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-emerald-700 dark:text-emerald-400 mb-3">
                  What you do well
                </p>
                <ul className="space-y-2">
                  {strengths.map((s, i) => (
                    <motion.li
                      key={i}
                      initial={{ opacity: 0, x: -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: 1.2 + i * 0.08 }}
                      className="flex items-start gap-2 text-sm text-coffee leading-relaxed"
                    >
                      <span className="text-emerald-500 mt-0.5 shrink-0">✓</span>
                      {s}
                    </motion.li>
                  ))}
                </ul>
              </Card>
            </motion.div>
          )}

          {areasToImprove.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 1.4 }}
            >
              <Card className="p-5 text-left border-amber-200 bg-amber-50/40 dark:bg-amber-950/20 dark:border-amber-800/40">
                <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-amber-700 dark:text-amber-400 mb-3">
                  Areas to work on
                </p>
                <ul className="space-y-2">
                  {areasToImprove.map((a, i) => (
                    <motion.li
                      key={i}
                      initial={{ opacity: 0, x: -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: 1.5 + i * 0.08 }}
                      className="flex items-start gap-2 text-sm text-coffee leading-relaxed"
                    >
                      <span className="text-amber-500 mt-0.5 shrink-0">→</span>
                      {a}
                    </motion.li>
                  ))}
                </ul>
              </Card>
            </motion.div>
          )}

          <Button
            size="lg"
            fullWidth
            onClick={() => {
              setOnboardingStep("welcome");
              setAssessmentResult(null);
              setAssessmentSkipped(false);
              onComplete();
            }}
          >
            Start learning
          </Button>
        </motion.div>
      </div>
    </div>
  );
}

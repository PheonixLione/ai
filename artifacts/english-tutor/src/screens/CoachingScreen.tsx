import { useCallback, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { StreakWidget, MilestoneToast, MILESTONES } from "../components/StreakWidget";
import { VoiceOrb } from "../components/VoiceOrb";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { TopBanner } from "../components/ui/TopBanner";
import { UpdateAvailableBanner } from "../components/ui/UpdateAvailableBanner";
import { CapacityNoticeModal } from "../components/ui/CapacityNoticeModal";
import { ThemeToggle } from "../components/ui/ThemeToggle";
import { BottomNav } from "../components/ui/BottomNav";
import { CorrectionCard } from "../components/CorrectionCard";
import { FeedbackModal } from "../components/FeedbackModal";
import { FeedbackFab } from "../components/FeedbackFab";
import { ScenarioIcon } from "../components/ScenarioIcon";
import { CalibrateButton } from "../components/CalibrateButton";
import { IeltsHintCard, type QuestionHint } from "../components/IeltsHintCard";
import { IS_MOBILE, IS_LOW_END } from "../lib/is-ios";
import { useAudioPipeline } from "../hooks/useAudioPipeline";
import { useWebSocket } from "../hooks/useWebSocket";
import { useUpdateChecker } from "../hooks/useUpdateChecker";
import { useCalibration } from "../hooks/useCalibration";
import { useNetworkStatus } from "../hooks/useNetworkStatus";
import { useWakeLock } from "../hooks/useWakeLock";
import { getApiBase } from "../lib/api";
import { buildPayload, postDiagnostics } from "../lib/diagnostics";
import { SCENARIOS, type Correction, type SessionState, type TopBannerState } from "../lib/session-types";

type CoachingScreenProps = {
  token: string;
  authUsername: string | null;
  onLogout: () => void;
  onShowDashboard: () => void;
};


export function CoachingScreen({ token, authUsername, onLogout, onShowDashboard }: CoachingScreenProps) {
  const [sessionState, setSessionState] = useState<SessionState>("idle");
  useWakeLock(sessionState !== "idle" && sessionState !== "error");
  const [connectingExtended, setConnectingExtended] = useState(false);
  const [statusText, setStatusText] = useState("Press 'Start Training' to begin");
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState("");
  const [micTestStatus, setMicTestStatus] = useState<"idle" | "testing" | "granted" | "denied">("idle");
  const [micTestMessage, setMicTestMessage] = useState("");
  const [corrections, setCorrections] = useState<Correction[]>([]);
  const [selectedScenario, setSelectedScenario] = useState<string | null>(null);
  const [correctionPrompt, setCorrectionPrompt] = useState<{ original: string; corrected: string } | null>(null);
  const [donePressedThisTurn, setDonePressedThisTurn] = useState(false);
  const [questionHint, setQuestionHint] = useState<QuestionHint | null>(null);
  const [showMobileFeedback, setShowMobileFeedback] = useState(false);
  const [showPostSessionFeedback, setShowPostSessionFeedback] = useState(false);

  const [currentStreak, setCurrentStreak] = useState(0);
  const [longestStreak, setLongestStreak] = useState(0);
  const [weekActivity, setWeekActivity] = useState<boolean[]>(Array(7).fill(false));
  const [milestoneStreak, setMilestoneStreak] = useState<number | null>(null);
  const [vadWarning, setVadWarning] = useState(false);
  const vadWarningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Container ref for the mic-volume visualizer bars. The rAF loop below
  // reads audio.micVolumeRef and mutates each bar's style directly —
  // bypasses React re-renders so the bars track voice at full 60fps.
  // See CLAUDE.md §21 "Mic-bars 60fps rule".
  const micBarsRef = useRef<HTMLDivElement>(null);
  const [topBanner, setTopBanner] = useState<TopBannerState>(null);
  const topBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionLimitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shownMilestonesRef = useRef<Set<number>>(new Set());

  const { updateAvailable, checkVersionRef } = useUpdateChecker();
  const calibration = useCalibration();

  const [vadFallbackSuggested, setVadFallbackSuggested] = useState(false);
  const [debugTranscript, setDebugTranscript] = useState<string>("");
  const debugTranscriptRef = useRef<string>("");
  const transcriptDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  const fetchStreakData = useCallback(async (authToken: string) => {
    try {
      // Same tz the Progress tab sends — without it the server falls back to UTC and
      // the home StreakWidget would compute a different week boundary than the same
      // widget on /progress. A side-effect of the dashboard route is also that it
      // writes users.timezone, so omitting tz here would race against the Progress
      // tab and corrupt the streak calculation, which reads users.timezone.
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const params = new URLSearchParams({ tz });
      const res = await fetch(`${getApiBase()}/api/dashboard?${params.toString()}`, {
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
      /* dashboard fetch is best-effort */
    }
  }, []);

  const [slowBannerHidden, setSlowBannerHidden] = useState(false);

  // Per-session telemetry counters. Reset on each startSession; drained on
  // stopSession to build the /api/diagnostics payload. endReasonRef is set
  // by whoever decides the session is over (user, error handler, network,
  // session-limit) immediately before they invoke stopSession.
  const errorCountRef = useRef(0);
  const endReasonRef = useRef<string>("user_end");
  const activeScenarioRef = useRef<string>("");
  const diagnosticsPostedRef = useRef(false);

  const stopSession = useCallback((showError?: { message: string }) => {
    // Telemetry — fire BEFORE stopAudio() because stopAudio closes the
    // AudioContext and nulls out related refs. Single-shot per session via
    // diagnosticsPostedRef so cleanup-on-unmount doesn't double-fire.
    const diag = audio.diagnosticsRef.current;
    const startedAt = audio.sessionStartedAtRef.current;
    if (diag && startedAt > 0 && !diagnosticsPostedRef.current) {
      diagnosticsPostedRef.current = true;
      const payload = buildPayload({
        audio: diag,
        scenario: activeScenarioRef.current,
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

    setCorrections([]);
    setCorrectionPrompt(null);
    setShowMobileFeedback(false);
    setVadWarning(false);
    if (vadWarningTimerRef.current) { clearTimeout(vadWarningTimerRef.current); vadWarningTimerRef.current = null; }
    if (sessionLimitTimerRef.current) { clearTimeout(sessionLimitTimerRef.current); sessionLimitTimerRef.current = null; }
    // Reset calibration so the next session forces a fresh mic check.
    // Per-session calibration handles environment changes (different room,
    // window opened, AC kicked on, headphones swapped) without leaning on
    // a stale measurement from minutes ago.
    calibration.reset();
    if (showError) {
      setSessionState("error");
      setStatusText(showError.message);
    } else {
      setSessionState("idle");
      setStatusText("Press 'Start Training' to begin");
      if (startedAt > 0 && !localStorage.getItem("aria_feedback_prompted")) {
        localStorage.setItem("aria_feedback_prompted", "1");
        setTimeout(() => setShowPostSessionFeedback(true), 800);
      }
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

  const startSession = useCallback(async (scenarioOverride?: string) => {
    if (!token) return;
    // Trigger an immediate version probe at the moment of intent. If a new
    // build is live, the banner will surface before the WebSocket opens.
    checkVersionRef.current();
    // Fresh per-session telemetry counters.
    errorCountRef.current = 0;
    endReasonRef.current = "user_end";
    diagnosticsPostedRef.current = false;
    const chosenScenario = scenarioOverride ?? selectedScenario ?? "casual_chat";
    activeScenarioRef.current = chosenScenario;
    try {
      audio.resetFluencySignals();
      if (topBannerTimerRef.current) { clearTimeout(topBannerTimerRef.current); topBannerTimerRef.current = null; }
      setTopBanner(null);
      setSessionState("connecting");
      setStatusText("Connecting...");

      await audio.startAudio({ selectedMicId });

      ws.connect({
        scenario: scenarioOverride ?? selectedScenario ?? "casual_chat",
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
            setCorrectionPrompt(null);
            audio.handleTurnComplete();
            setDonePressedThisTurn(false);
            if (transcriptDebounceRef.current) { clearTimeout(transcriptDebounceRef.current); transcriptDebounceRef.current = null; }
            if (debugTranscriptRef.current) setDebugTranscript(debugTranscriptRef.current);
          },
          onGrammarCorrection: (original, corrected, mistakeType) => {
            const newCorrection: Correction = {
              id: crypto.randomUUID(),
              original,
              corrected,
              mistakeType,
            };
            setCorrections((prev) => [newCorrection, ...prev]);
          },
          onCorrectionPrompt: (original, corrected) => {
            setCorrectionPrompt({ original, corrected });
          },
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
          onAssessmentComplete: () => { /* not used in coaching */ },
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
          onQuestionHint: (hint) => setQuestionHint(hint),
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
  }, [audio, ws, token, selectedScenario, selectedMicId, stopSession, submitFluencyAndCleanup, checkVersionRef]);

  const interruptAi = useCallback(() => {
    if (!audio.sessionActiveRef.current) return;
    if (!audio.isAiSpeakingRef.current) return;
    audio.stopAiAudio();
    ws.send({ type: "interrupt" });
    setSessionState("listening");
    setStatusText("Speak now...");
  }, [audio, ws]);

  const handleBargeInStart = useCallback(() => {
    if (!audio.sessionActiveRef.current) return;
    audio.startBargeIn();
    ws.send({ type: "bargeInStart" });
    setSessionState("listening");
    setStatusText("Speak now — release when done");
  }, [audio, ws]);

  const handleBargeInEnd = useCallback(() => {
    if (!audio.sessionActiveRef.current) return;
    if (!audio.isBargeInActiveRef.current) return;
    audio.endBargeIn();
    ws.send({ type: "bargeInEnd" });
    ws.send({ type: "user_done_speaking" });
    setDonePressedThisTurn(true);
    setStatusText("Aira is thinking...");
  }, [audio, ws]);

  // Cleanup on unmount
  useEffect(() => {
    return () => { stopSession(); };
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

  // One-time cleanup: purge any stale Gemini session resumption tokens that
  // were stored by previous versions of the app. These caused Aira to resume
  // old sessions mid-stream, leading to garbled openings.
  useEffect(() => {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("session_token_uid_")) keysToRemove.push(key);
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  }, []);

  // Enumerate available microphone devices; re-run when devices change
  const enumerateMicDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setMicDevices(all.filter((d) => d.kind === "audioinput"));
    } catch { /* device enumeration is best-effort */ }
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
      await enumerateMicDevices();
      setMicTestStatus("granted");
      setMicTestMessage(`Mic access granted: "${track?.label || "Unknown device"}"`);
    } catch (err) {
      console.error("Mic test failed:", err);
      setMicTestStatus("denied");
      setMicTestMessage(`Mic error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [selectedMicId, enumerateMicDevices]);

  // Initial streak fetch
  useEffect(() => {
    fetchStreakData(token);
  }, [token, fetchStreakData]);

  // Refresh streak after a session ends
  const prevSessionStateRef = useRef<SessionState>("idle");
  useEffect(() => {
    const wasActive = prevSessionStateRef.current !== "idle" && prevSessionStateRef.current !== "error";
    const isNowIdle = sessionState === "idle";
    if (wasActive && isNowIdle) {
      setTimeout(() => fetchStreakData(token), 1500);
    }
    prevSessionStateRef.current = sessionState;
  }, [sessionState, token, fetchStreakData]);

  useEffect(() => {
    if (sessionState === "listening" || sessionState === "idle") {
      setDebugTranscript("");
    }
    if (sessionState === "idle") {
      setQuestionHint(null);
    }
  }, [sessionState]);

  // After 5 seconds in "connecting", switch the loading copy to a longer reassurance.
  useEffect(() => {
    if (sessionState !== "connecting") {
      setConnectingExtended(false);
      return;
    }
    const id = window.setTimeout(() => setConnectingExtended(true), 5000);
    return () => window.clearTimeout(id);
  }, [sessionState]);

  // Spacebar hold-to-speak: keydown interrupts AI + starts barge-in, keyup ends + signals done
  const spaceHeldRef = useRef(false);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !e.repeat && audio.sessionActiveRef.current && audio.isAiSpeakingRef.current) {
        e.preventDefault();
        spaceHeldRef.current = true;
        interruptAi();
        handleBargeInStart();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space" && spaceHeldRef.current) {
        e.preventDefault();
        spaceHeldRef.current = false;
        handleBargeInEnd();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [interruptAi, audio, handleBargeInStart, handleBargeInEnd]);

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

  // Global pointer/touch release ends barge-in safely
  useEffect(() => {
    const onGlobalRelease = () => { handleBargeInEnd(); };
    window.addEventListener("pointerup", onGlobalRelease);
    window.addEventListener("touchend", onGlobalRelease);
    return () => {
      window.removeEventListener("pointerup", onGlobalRelease);
      window.removeEventListener("touchend", onGlobalRelease);
    };
  }, [handleBargeInEnd]);

  const isActive = sessionState !== "idle";
  const showUpdateBanner = updateAvailable && (sessionState === "idle" || sessionState === "error");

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
    <div className="min-h-[100svh] bg-bone text-coffee flex flex-col md:flex-row relative overflow-x-hidden">
      {/* Launch-capacity heads-up. Component handles its own
          first-time-show + dismiss-persistence; we just gate it on idle so
          it doesn't pop up mid-session if the user reloads. */}
      {!isActive && <CapacityNoticeModal />}
      <UpdateAvailableBanner visible={showUpdateBanner} />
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
      <TopBanner
        message={vadFallbackSuggested ? "Your environment seems noisy — try using headphones or hold the spacebar while speaking for best results." : null}
        tone="warning"
        onDismiss={() => setVadFallbackSuggested(false)}
      />
      <TopBanner
        message={isActive && network.isSlow && !slowBannerHidden ? "Slow internet — expect some errors and lags." : null}
        tone="warning"
        onDismiss={() => setSlowBannerHidden(true)}
      />

      {/* Top bar — shifted inward during active session so it doesn't sit on top of the
          right-side feedback rail (which is `md:w-80 xl:w-96`). */}
      <div
        className={`absolute top-3 right-3 md:top-5 ${
          isActive ? "md:right-[21rem] xl:right-[25rem]" : "md:right-5"
        } z-20 flex items-center gap-2`}
      >
        {authUsername && !isActive && (
          <span className="hidden sm:inline-block font-mono text-[11px] uppercase tracking-widest text-stone mr-1">
            {authUsername}
          </span>
        )}
        <ThemeToggle />
        {!isActive && (
          <Button
            variant="soft"
            size="sm"
            onClick={onShowDashboard}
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
        <Button variant="ghost" size="sm" onClick={onLogout} className="hidden md:inline-flex">Log out</Button>
      </div>

      {/* Hero column */}
      <div className="relative z-10 flex flex-col items-center justify-center flex-1 gap-9 md:gap-12 px-5 md:px-10 pt-20 pb-28 md:py-12 text-center min-w-0">
        <AnimatePresence>
          {questionHint && sessionState === "listening" && <IeltsHintCard hint={questionHint} />}
        </AnimatePresence>
        <header className="space-y-1.5 max-w-full">
          <p className="font-mono text-[10px] uppercase tracking-[0.3em] text-stone">
            {isActive ? "Live session" : "Coach Aira"}
          </p>
          {isActive ? (
            <h1 className="font-voice text-coffee text-3xl md:text-4xl leading-tight">
              {sessionState === "listening" ? "I'm listening." :
               sessionState === "ai-speaking" ? "Take your time…" :
               sessionState === "connecting"
                 ? (connectingExtended ? "Almost ready… this can take a few seconds" : "Aira is warming up…")
                 :
               sessionState === "error" ? "Something went off." :
               "Ready when you are."}
            </h1>
          ) : (
            <h1 className="font-display text-coffee text-3xl md:text-5xl leading-[0.95]">
              What would you like<br />
              to <em className="font-voice text-coral">practice</em> today?
            </h1>
          )}
        </header>

        {isActive && (
          <div className="flex items-center justify-center gap-2 px-4 py-2 rounded-full bg-coral/10 border border-coral/20">
            <svg className="w-4 h-4 text-coral shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
            </svg>
            <p className="text-coral font-semibold text-xs">
              If Aira doesn&apos;t respond, just say <span className="font-bold">&quot;hello&quot;</span> to continue
            </p>
          </div>
        )}

        {isActive && <VoiceOrb state={sessionState} micVolume={audio.micVolume} aiAnalyserRef={audio.aiAnalyserRef} aiAudioLevelRef={audio.aiAudioLevelRef} getAiAudioLevel={audio.getAiAudioLevel} size={220} lowEnd={IS_LOW_END} />}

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
            <div ref={micBarsRef} className="flex gap-[3px] items-center justify-center h-[22px]">
              {Array.from({ length: IS_LOW_END ? 8 : IS_MOBILE ? 16 : 28 }).map((_, i) => (
                <span
                  key={i}
                  className="w-[2px] rounded-full bg-coral/60"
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
          {/* Mic-debug box only in dev — kept small and out of the way */}
          {import.meta.env.DEV && isActive && sessionState !== "error" && (
            <div className="mx-auto max-w-xs rounded-[var(--radius-md)] bg-cream border border-line px-3 py-2 text-left font-mono text-[11px] leading-relaxed space-y-0.5">
              <p className="text-stone uppercase tracking-widest text-[9px]">Mic debug</p>
              <p>
                <span className="text-stone">RMS </span>
                <span className={audio.micRmsDebug > calibration.threshold ? "text-coral font-bold" : "text-coffee"}>{audio.micRmsDebug.toFixed(4)}</span>
                <span className="text-stone"> · threshold {calibration.threshold.toFixed(4)}</span>
              </p>
              {audio.micRmsDebug === 0 && (
                <p className="text-amber text-[10px] leading-tight pt-1 border-t border-line mt-1">
                  RMS is 0 — try opening the app in a new tab if you're in an embedded preview.
                </p>
              )}
            </div>
          )}
        </div>

        {isActive && sessionState === "listening" && (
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
                  <span className="font-mono text-[10px] uppercase tracking-wider text-emerald-500 flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" /> Working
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
                variant="outline"
                size="md"
                fullWidth
                onClick={testMicrophone}
                disabled={micTestStatus === "testing"}
                loading={micTestStatus === "testing"}
              >
                {micTestStatus === "testing" ? "Testing…" : "Test microphone"}
              </Button>
              {micTestMessage && (
                <p className={`text-xs leading-relaxed break-words ${micTestStatus === "granted" ? "text-emerald-600" : micTestStatus === "denied" ? "text-error" : "text-stone"}`}>
                  {micTestMessage}
                </p>
              )}
              <div className="pt-3 border-t border-line space-y-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-stone">Calibration</p>
                <CalibrateButton deviceId={selectedMicId || undefined} fullWidth />
              </div>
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
                  className="pt-1 space-y-2"
                >
                  <Button
                    size="lg"
                    fullWidth
                    onClick={() => startSession()}
                    disabled={!calibration.isCalibrated}
                  >
                    Start training
                  </Button>
                  {!calibration.isCalibrated && (
                    <p className="text-stone text-xs text-center font-sans">
                      Calibrate your mic above first — it only takes 2 seconds.
                    </p>
                  )}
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
                {/* Stop button hidden for launch — kept for future use */}
                {false && (
                <div className="flex flex-col items-center gap-1.5">
                  <button
                    onClick={interruptAi}
                    onTouchEnd={(e) => { e.preventDefault(); interruptAi(); }}
                    aria-label="Stop Aira"
                    className="w-16 h-16 rounded-full flex items-center justify-center bg-error text-bone shadow-lg shadow-error/25 transition-all duration-150 active:scale-95 focus:outline-none focus:ring-2 focus:ring-error focus:ring-offset-2 focus:ring-offset-bone select-none"
                  >
                    <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
                  </button>
                  <span className="font-mono text-[10px] uppercase tracking-widest text-stone">Stop</span>
                </div>
                )}
                <div className="flex flex-col items-center gap-1.5">
                  <button
                    onPointerDown={handleBargeInStart}
                    onPointerUp={handleBargeInEnd}
                    onPointerLeave={handleBargeInEnd}
                    onTouchStart={(e) => { e.preventDefault(); handleBargeInStart(); }}
                    onTouchEnd={(e) => { e.preventDefault(); handleBargeInEnd(); }}
                    aria-label="Interrupt — hold to speak"
                    className="w-16 h-16 rounded-full flex items-center justify-center bg-coral text-bone shadow-lg shadow-coral/25 transition-all duration-150 active:scale-95 focus:outline-none focus:ring-2 focus:ring-coral focus:ring-offset-2 focus:ring-offset-bone select-none"
                  >
                    <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
                    </svg>
                  </button>
                  <span className="font-mono text-[10px] uppercase tracking-widest text-stone">Interrupt</span>
                </div>
              </div>
            )}
            {sessionState === "ai-speaking" && (
              <div className="flex flex-col items-center gap-1 max-w-xs text-center">
                <p className="text-stone text-xs select-none">
                  Want to jump in? Hold the button while you speak — Aira will pause and listen.
                </p>
                <p className="text-stone/60 text-[10px] select-none">
                  On PC, hold <kbd className="px-1 py-0.5 rounded bg-cream border border-line text-coffee font-mono text-[10px]">Space</kbd> instead
                </p>
              </div>
            )}
            {sessionState === "error" ? (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => {
                    // Clean exit from error state, then immediately start a fresh
                    // session with the same scenario. Gemini Live can't resume an
                    // existing session, but memories + recent summaries keep the
                    // new session feeling continuous from the model's side.
                    stopSession();
                    setTimeout(() => { void startSession(); }, 50);
                  }}
                >
                  Try again
                </Button>
                <Button variant="outline" size="md" onClick={() => stopSession()}>End session</Button>
              </div>
            ) : (
              <Button variant="outline" size="md" onClick={() => stopSession()}>End session</Button>
            )}
          </div>
        )}

        {sessionState === "error" && (
          <p className="text-xs text-stone px-4 break-words max-w-md">Connection dropped — this can happen on shaky WiFi or cellular. Tap "Try again" to keep practicing.</p>
        )}
      </div>

      {/* Audio-paused-by-browser prompt */}
      <AnimatePresence>
        {audio.showAudioPrompt && (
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
              onClick={() => audio.resumeAudio()}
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
            className="hidden md:flex md:sticky md:top-0 md:h-[100dvh] relative z-10 w-80 xl:w-96 flex-col border-l border-line bg-cream"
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

      {showPostSessionFeedback && (
        <FeedbackModal onClose={() => setShowPostSessionFeedback(false)} />
      )}

      {!isActive && <FeedbackFab />}

      {/* Mobile bottom nav — only shown when not in a live session, since active session has its own controls */}
      {!isActive && (
        <BottomNav
          active="session"
          onChange={(next) => {
            if (next === "progress" || next === "memory") {
              onShowDashboard();
            }
          }}
        />
      )}
    </div>
  );
}

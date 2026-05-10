import { useCallback, useEffect, useRef, useState } from "react";
import { downsampleBuffer, decodeGeminiAudio } from "../lib/audio-utils";
import { IS_IOS, IS_MOBILE, IS_LOW_END } from "../lib/is-ios";
import type { AudioDiagnostics } from "../lib/diagnostics";
import type { SessionState } from "../lib/session-types";

// ─────────────────────────────────────────────────────────────────────────────
// useAudioPipeline — owns AudioContext, mic capture, VAD, AI playback,
// barge-in audio, and the volume rAF loop. Does NOT own the WebSocket.
//
// Both AssessmentScreen and CoachingScreen instantiate this hook. The VAD
// silence-frame threshold is configurable per screen (assessment uses a longer
// silence window to tolerate genuine mid-sentence pauses in fluency answers).
//
// Wiring: the screen passes callbacks for the events the audio loop needs to
// produce (binary mic frames, activityStart/End VAD signals, sessionState/
// statusText updates). The screen's WebSocket layer listens for those and
// forwards to the server.
// ─────────────────────────────────────────────────────────────────────────────

export type FluencySignals = {
  pauseMs: number[];
  wordCounts: number[];
  longWordCounts: number[];
  lastActivityEndMs: number | null;
};

export type AudioPipelineCallbacks = {
  // VAD detected speech start — caller forwards `{type:"activityStart"}` to server.
  onActivityStart: () => void;
  // VAD detected silence after speech — caller forwards `{type:"activityEnd"}`.
  onActivityEnd: () => void;
  // PCM frame ready — caller sends binary to server (must already check WS state).
  onMicAudioFrame: (buf: ArrayBuffer) => void;
  // Session state machine writes (listening / ai-speaking).
  setSessionState: (s: SessionState) => void;
  setStatusText: (t: string) => void;
  // Optional: invoked when WS open check needed by audio loop early-out.
  isWsOpen: () => boolean;
  // Phase 2: fired when VAD detects too many spurious short-speech turns,
  // suggesting the environment is too noisy for energy-based VAD.
  onVadFallbackNeeded?: () => void;
};

export type StartAudioOptions = {
  selectedMicId?: string;
};

export type UseAudioPipelineOptions = {
  silenceFramesToEnd?: number;
  // RMS threshold used by the VAD to distinguish speech from silence.
  // Per-session-calibrated by useCalibration — measures the user's actual
  // ambient noise floor (95th percentile RMS over a 2 s baseline) and sets
  // threshold = clamp(ambient * 2.5, 0.008, 0.04). Floor 0.008 preserves
  // behaviour on quiet desktops with the maintainer's headset; ceiling 0.04
  // prevents the threshold from going so high that real speech can't cross.
  // See useCalibration.ts and the CalibrateMicModal flow.
  speechThreshold: number;
  callbacks: AudioPipelineCallbacks;
};

export type UseAudioPipelineResult = {
  startAudio: (opts: StartAudioOptions) => Promise<void>;
  stopAudio: () => void;
  enqueueAiAudio: (base64Data: string, mimeType?: string) => Promise<void>;
  stopAiAudio: () => void;
  resumeAudio: () => Promise<void>;
  handleTurnComplete: () => void;
  startBargeIn: () => void;
  endBargeIn: () => void;
  micVolume: number;
  aiVolume: number;
  micRmsDebug: number;
  showAudioPrompt: boolean;
  setShowAudioPrompt: React.Dispatch<React.SetStateAction<boolean>>;
  // Refs exposed read-only for the WS layer (gating, fluency POST, etc.).
  isAiSpeakingRef: React.MutableRefObject<boolean>;
  sessionActiveRef: React.MutableRefObject<boolean>;
  isMicActiveRef: React.MutableRefObject<boolean>;
  isBargeInActiveRef: React.MutableRefObject<boolean>;
  fluencySignalsRef: React.MutableRefObject<FluencySignals>;
  // 60-fps unthrottled mic-volume signal for direct DOM mutation. The
  // `micVolume` state above is gated by RENDER_THRESHOLD = 0.02 to avoid
  // spamming React renders for the orb (which only needs ~20 fps), but the
  // mic-bars visualizer needs every frame to feel buttery — read this ref
  // inside a screen-owned rAF loop and mutate styles directly. See
  // CLAUDE.md §21 "Mic-bars 60fps rule".
  micVolumeRef: React.MutableRefObject<number>;
  // AI-side AnalyserNode exposed so VoiceOrb can sample real frequency data
  // at 60 fps for the wave-bar visualizer. Each bar tracks its own bin
  // (different frequency band) so the bars "dance" with Aria's voice
  // instead of running a fake fixed-cadence keyframe loop. Read-only via
  // `aiAnalyserRef.current` — the AnalyserNode itself is owned by the hook
  // and torn down in stopAudio. See CLAUDE.md §21 "AI-bars 60fps rule".
  aiAnalyserRef: React.MutableRefObject<AnalyserNode | null>;
  // iOS Safari fallback for the AI wave-bar visualizer. WebKit's AnalyserNode
  // sometimes returns all-zero `getByteFrequencyData` even when audio is
  // playing through it — same family of bug we hit on the mic side. This ref
  // holds a normalised RMS of Aria's outgoing audio, computed in a
  // ScriptProcessor that taps masterGain. Plain JS over PCM samples, immune
  // to the WebKit analyser issue. VoiceOrb falls back to this when the FFT
  // path is empty.
  aiAudioLevelRef: React.MutableRefObject<number>;
  // iOS-only AI audio level reader, primary visualiser source on iPhone /
  // iPad. Reads precomputed RMS slices indexed by audioCtx.currentTime —
  // the data is captured from the raw decoded PCM BEFORE it's handed to
  // Web Audio, so it's completely independent of WebKit's broken analyser
  // and ScriptProcessor-tap behaviour on buffered playback. Returns 0 on
  // desktop browsers (envelope queue is only populated on mobile), so PC
  // code paths that fall through to this never see anything but zero and
  // the FFT path keeps winning. Range 0..1.
  getAiAudioLevel: () => number;
  resetFluencySignals: () => void;
  // Capability snapshot captured during startAudio. Read at session end to
  // build the /api/diagnostics payload. Null until startAudio resolves.
  diagnosticsRef: React.MutableRefObject<AudioDiagnostics | null>;
  // Date.now() at the moment startAudio finished wiring the pipeline. 0 if
  // no session ever started in this hook instance. Used to compute
  // sessionDurationMs at session end.
  sessionStartedAtRef: React.MutableRefObject<number>;
};

export function useAudioPipeline(opts: UseAudioPipelineOptions): UseAudioPipelineResult {
  // Keep callbacks in a ref so the audio loop closure always sees the latest
  // versions without requiring the loop to be torn down on every screen render.
  const callbacksRef = useRef(opts.callbacks);
  callbacksRef.current = opts.callbacks;

  const silenceFramesRef = useRef(opts.silenceFramesToEnd ?? 18);
  silenceFramesRef.current = opts.silenceFramesToEnd ?? 18;

  const speechThresholdRef = useRef(opts.speechThreshold);
  speechThresholdRef.current = opts.speechThreshold;

  // ── Audio refs ──────────────────────────────────────────────────────────
  const audioCtxRef = useRef<AudioContext | null>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  // Analyser sitting between masterGain and destination — taps Aria's outgoing
  // audio so the orb can pulse with her voice during ai-speaking. Read-through;
  // does not change the audio that reaches the speakers.
  const aiAnalyserRef = useRef<AnalyserNode | null>(null);
  // Holds an iOS-safe normalised RMS of the AI audio (0..1). Written to in
  // the AI-side ScriptProcessor's onaudioprocess; read by VoiceOrb's wave-bar
  // rAF as a fallback when WebKit's AnalyserNode returns all zeros.
  const aiAudioLevelRef = useRef<number>(0);
  // Hold the ScriptProcessor + silent-gain pair created for the AI-RMS probe
  // so they can be disconnected on stopAudio.
  const aiProbeRef = useRef<ScriptProcessorNode | null>(null);
  const aiProbeSilentGainRef = useRef<GainNode | null>(null);
  // iOS-only AI envelope ring buffer. Each entry covers one decoded chunk
  // and stores the audioCtx-time when it was scheduled to start playing,
  // the per-slice RMS array (slices are ~20 ms each), and the slice
  // duration. getAiAudioLevel() walks this list, finds the entry whose
  // [start, end] window contains the current audioCtx time, returns the
  // matching slice's RMS normalised to 0..1.
  //
  // We populate this only when IS_IOS — the cost is small (one RMS pass
  // per chunk) but still pointless on PC, where the FFT path works.
  type AiEnvelopeWindow = {
    startTime: number;
    sliceDuration: number;
    slices: Float32Array;
  };
  const aiEnvelopeQueueRef = useRef<AiEnvelopeWindow[]>([]);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const turnCompleteReceivedRef = useRef(false);
  const isAiSpeakingRef = useRef(false);
  // Timestamp (Date.now()) of the moment AI playback most recently finished.
  // Used to gate VAD for ~150 ms after AI stops, so the speaker fade-out tail
  // (which the mic picks up on laptop speakers when echoCancellation under-
  // performs) doesn't trigger a phantom activityStart. See processor's onaudioprocess.
  const lastAiSpokeAtRef = useRef(0);
  const isMicActiveRef = useRef(false);
  const animFrameRef = useRef<number>(0);
  const sessionActiveRef = useRef(false);
  const isBargeInActiveRef = useRef(false);
  const needsSpeechStateResetRef = useRef(false);
  const keepAliveOscRef = useRef<OscillatorNode | null>(null);
  const pendingGreetingChunks = useRef<Array<{ base64Data: string; mimeType?: string }>>([]);
  const isFirstChunkOfTurnRef = useRef(true);
  // 60-fps mic volume — written every rAF frame, ungated. Used by screens'
  // mic-bars rAF loops for direct DOM mutation; bypasses React's render
  // cycle entirely. See returned interface comment for rationale.
  const micVolumeRef = useRef(0);
  // Capability snapshot + session-start timestamp for /api/diagnostics.
  // Populated at the end of startAudio.
  const diagnosticsRef = useRef<AudioDiagnostics | null>(null);
  const sessionStartedAtRef = useRef(0);

  // Fluency signal accumulators
  const fluencySignalsRef = useRef<FluencySignals>({
    pauseMs: [],
    wordCounts: [],
    longWordCounts: [],
    lastActivityEndMs: null,
  });

  const [micVolume, setMicVolume] = useState(0);
  const [aiVolume, setAiVolume] = useState(0);
  const [micRmsDebug, setMicRmsDebug] = useState(0);
  const [showAudioPrompt, setShowAudioPrompt] = useState(false);

  const resetFluencySignals = useCallback(() => {
    fluencySignalsRef.current = { pauseMs: [], wordCounts: [], longWordCounts: [], lastActivityEndMs: null };
  }, []);

  const stopAiAudio = useCallback(() => {
    if (keepAliveOscRef.current) {
      try { keepAliveOscRef.current.stop(); } catch { /* osc already stopped */ }
      keepAliveOscRef.current = null;
    }
    if (masterGainRef.current && audioCtxRef.current) {
      const now = audioCtxRef.current.currentTime;
      masterGainRef.current.gain.cancelScheduledValues(0);
      masterGainRef.current.gain.setValueAtTime(0, now);
    }
    activeSourcesRef.current.forEach((src) => {
      try { src.stop(); } catch { /* source already ended */ }
    });
    activeSourcesRef.current.clear();
    aiEnvelopeQueueRef.current = [];
    nextPlayTimeRef.current = 0;
    turnCompleteReceivedRef.current = false;
    isAiSpeakingRef.current = false;
    lastAiSpokeAtRef.current = Date.now();
    isFirstChunkOfTurnRef.current = true;
  }, []);

  // iOS-only AI audio level reader. Walks the envelope queue from newest
  // back to oldest to find the window covering audioCtx.currentTime, then
  // returns that slice's RMS normalised to 0..1. The 0.18 saturation point
  // matches typical Gemini Live TTS levels (peaks around 0.20-0.25). On
  // non-iOS the queue is never populated, so this just returns 0 — safe
  // to call from the orb's rAF without an IS_IOS check at every tick.
  const getAiAudioLevel = useCallback((): number => {
    const ctx = audioCtxRef.current;
    if (!ctx) return 0;
    const queue = aiEnvelopeQueueRef.current;
    if (queue.length === 0) return 0;
    const t = ctx.currentTime;
    for (let i = queue.length - 1; i >= 0; i--) {
      const win = queue[i];
      const end = win.startTime + win.slices.length * win.sliceDuration;
      if (t >= win.startTime && t < end) {
        const idx = Math.min(
          win.slices.length - 1,
          Math.floor((t - win.startTime) / win.sliceDuration),
        );
        const rms = win.slices[idx] || 0;
        return Math.min(1, rms / 0.18);
      }
    }
    return 0;
  }, []);

  const enqueueAiAudio = useCallback(
    async (base64Data: string, mimeType?: string) => {
      if (!audioCtxRef.current || !masterGainRef.current) return;

      // Stop the keep-alive oscillator on the very first real audio chunk
      if (keepAliveOscRef.current) {
        try { keepAliveOscRef.current.stop(); } catch { /* osc already stopped */ }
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
        const fadeFrames = Math.min(64, channelData.length); // ~2.7ms at 24kHz — prevents click without clipping consonants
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
        // Slightly behind — snap to now. AudioContext mixer sums overlaps gracefully.
        nextPlayTimeRef.current = currentTime;
      }

      // iOS-only: precompute a per-slice RMS envelope for THIS chunk and
      // queue it indexed by the audioCtx time at which the chunk will start
      // playing. VoiceOrb's wave-bar rAF reads this when WebKit's analyser
      // returns nothing. The envelope is computed from the float32 PCM we
      // already have in hand — the data path is untouched and PC stays on
      // its FFT loop with no extra work (queue is never populated when
      // !IS_IOS).
      if (IS_IOS || IS_MOBILE) {
        const SLICE_SECONDS = IS_LOW_END ? 0.04 : 0.02;
        const sliceSamples = Math.max(1, Math.floor(sampleRate * SLICE_SECONDS));
        const sliceCount = Math.floor(float32Data.length / sliceSamples);
        if (sliceCount > 0) {
          const slices = new Float32Array(sliceCount);
          for (let s = 0; s < sliceCount; s++) {
            const offset = s * sliceSamples;
            let sumSq = 0;
            for (let i = 0; i < sliceSamples; i++) {
              const v = float32Data[offset + i];
              sumSq += v * v;
            }
            slices[s] = Math.sqrt(sumSq / sliceSamples);
          }
          aiEnvelopeQueueRef.current.push({
            startTime: nextPlayTimeRef.current,
            sliceDuration: SLICE_SECONDS,
            slices,
          });
          // Drop windows that ended more than 1s ago — keeps the queue
          // bounded even on long sessions.
          const cutoff = currentTime - 1;
          const queue = aiEnvelopeQueueRef.current;
          while (queue.length > 0) {
            const head = queue[0];
            const headEnd = head.startTime + head.slices.length * head.sliceDuration;
            if (headEnd < cutoff) queue.shift();
            else break;
          }
        }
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
          lastAiSpokeAtRef.current = Date.now();
          // Keep AudioContext alive for mic capture after AI stops speaking
          if (audioCtxRef.current?.state === "suspended") {
            audioCtxRef.current.resume().catch(() => { /* resume requires gesture */ });
          }
          if (isMicActiveRef.current) {
            callbacksRef.current.setSessionState("listening");
            callbacksRef.current.setStatusText("Speak naturally — pause when done");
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
        callbacksRef.current.setSessionState("ai-speaking");
        callbacksRef.current.setStatusText("AI is speaking...");
      }
    },
    []
  );

  const resumeAudio = useCallback(async () => {
    if (!audioCtxRef.current) return;
    try {
      await audioCtxRef.current.resume();
    } catch { /* resume requires user gesture */ }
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

  const handleTurnComplete = useCallback(() => {
    // Ensure AudioContext is running so the mic analyser works immediately
    if (audioCtxRef.current?.state === "suspended") {
      audioCtxRef.current.resume().catch(() => { /* resume requires gesture */ });
    }
    if (activeSourcesRef.current.size === 0) {
      // Nothing still playing — safe to reset immediately for the next turn
      nextPlayTimeRef.current = 0;
      isFirstChunkOfTurnRef.current = true;
      isAiSpeakingRef.current = false;
      lastAiSpokeAtRef.current = Date.now();
      if (isMicActiveRef.current) {
        callbacksRef.current.setSessionState("listening");
        callbacksRef.current.setStatusText("Speak naturally — pause when done");
      }
    } else {
      // Audio still draining — defer reset to source.onended to avoid overlap
      turnCompleteReceivedRef.current = true;
    }
  }, []);

  const startBargeIn = useCallback(() => {
    if (!sessionActiveRef.current) return;
    if (isBargeInActiveRef.current) return;
    isBargeInActiveRef.current = true;
    stopAiAudio();
  }, [stopAiAudio]);

  const endBargeIn = useCallback(() => {
    if (!isBargeInActiveRef.current) return;
    isBargeInActiveRef.current = false;
    needsSpeechStateResetRef.current = true;
  }, []);

  const stopAudio = useCallback(() => {
    sessionActiveRef.current = false;
    isMicActiveRef.current = false;
    isBargeInActiveRef.current = false;

    stopAiAudio();
    pendingGreetingChunks.current = [];

    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = 0;
    }
    if (processorRef.current) { processorRef.current.disconnect(); processorRef.current = null; }
    if (sourceNodeRef.current) { sourceNodeRef.current.disconnect(); sourceNodeRef.current = null; }
    if (analyserRef.current) { analyserRef.current.disconnect(); analyserRef.current = null; }
    if (aiAnalyserRef.current) { aiAnalyserRef.current.disconnect(); aiAnalyserRef.current = null; }
    if (aiProbeRef.current) { aiProbeRef.current.onaudioprocess = null; aiProbeRef.current.disconnect(); aiProbeRef.current = null; }
    if (aiProbeSilentGainRef.current) { aiProbeSilentGainRef.current.disconnect(); aiProbeSilentGainRef.current = null; }
    aiAudioLevelRef.current = 0;
    if (masterGainRef.current) { masterGainRef.current.disconnect(); masterGainRef.current = null; }
    if (mediaStreamRef.current) { mediaStreamRef.current.getTracks().forEach((t) => t.stop()); mediaStreamRef.current = null; }
    if (audioCtxRef.current) { audioCtxRef.current.close(); audioCtxRef.current = null; }

    setMicVolume(0);
    setAiVolume(0);
    setShowAudioPrompt(false);
  }, [stopAiAudio]);

  const startAudio = useCallback(
    async (startOpts: StartAudioOptions) => {
      // ─────────────────────────────────────────────────────────────────
      // iOS Safari speaker-routing fix: create the AudioContext and play a
      // tiny silent priming buffer BEFORE acquiring the mic. iOS ties its
      // OS audio route to whichever subsystem opens first — if getUserMedia
      // runs first, iOS picks "voice chat" routing and Aria's voice plays
      // through the earpiece (user has to hold phone to ear). Opening
      // playback first locks the route to "media" (loudspeaker), and the
      // subsequent getUserMedia call doesn't downgrade it.
      //
      // latencyHint:"interactive" gives lower-latency mode on mobile — and
      // matters for the audio session category iOS picks.
      //
      // sampleRate: 16000 is a *hint*. When honoured, the entire pipeline
      // runs natively at the same rate Gemini Live wants, so downsampleBuffer
      // becomes a no-op (saves ~1-2% CPU on slow laptops) and there's no
      // resample-induced phase smearing on weak mics. Browsers that ignore
      // the hint (Safari, some Android Chrome builds) still work — every
      // downstream call uses audioCtx.sampleRate, and downsampleBuffer
      // resamples to 16k regardless.
      // ─────────────────────────────────────────────────────────────────
      const audioCtx = new AudioContext({ latencyHint: "interactive" });
      audioCtxRef.current = audioCtx;
      try {
        await audioCtx.resume();
      } catch {
        // Some iOS versions reject resume() outside a user-gesture frame;
        // we fall back to the showAudioPrompt path inside enqueueAiAudio.
      }

      // statechange fires on iOS when an interruption (call, Siri, alarm)
      // suspends the audio engine, or when the user backgrounds the tab and
      // returns. Surface a tap-to-resume prompt the moment the engine is no
      // longer running, so the user understands why their mic / Aria's voice
      // stopped working without having to tap blindly.
      audioCtx.addEventListener("statechange", () => {
        const state = audioCtx.state as string;
        if (state === "suspended" || state === "interrupted") {
          if (sessionActiveRef.current) setShowAudioPrompt(true);
        } else if (state === "running") {
          setShowAudioPrompt(false);
        }
      });

      // Speaker-routing primer: 30ms of silence through destination, played
      // BEFORE getUserMedia, so iOS picks loudspeaker routing.
      const primerBuf = audioCtx.createBuffer(1, Math.ceil(audioCtx.sampleRate * 0.03), audioCtx.sampleRate);
      const primerSrc = audioCtx.createBufferSource();
      primerSrc.buffer = primerBuf;
      primerSrc.connect(audioCtx.destination);
      primerSrc.start();

      // Mic constraints: drop the explicit `sampleRate` value — iOS Safari
      // can interpret raw values as `exact` and reject the whole acquire on
      // devices that natively run at 44.1kHz. The downsampler below uses
      // audioCtx.sampleRate so any rate is fine.
      //
      // autoGainControl: true (flipped 2026-05-01). Was false because raw
      // breath/silence amplification by AGC defeated the old hardcoded
      // SPEECH_THRESHOLD = 0.008 tuning. Now that the threshold is
      // per-session calibrated against the post-AGC signal (see
      // useCalibration), AGC's level normalisation becomes net upside —
      // it makes the threshold portable across mics with very different
      // raw signal levels (laptop built-in vs headset vs USB), which is
      // the failure mode that drove this whole change.
      const audioConstraints: MediaTrackConstraints = {
        noiseSuppression: true,
        echoCancellation: true,
        autoGainControl: true,
        channelCount: 1,
      };
      if (startOpts.selectedMicId) audioConstraints.deviceId = { exact: startOpts.selectedMicId };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      mediaStreamRef.current = stream;

      // Log which mic device is actually active
      const micTrack = stream.getAudioTracks()[0];
      if (micTrack) {
        const s = micTrack.getSettings();
        console.log("Session mic — label:", micTrack.label || "(no label)", "| deviceId:", s.deviceId || "(none)", "| sampleRate:", s.sampleRate, "| readyState:", micTrack.readyState);
      }

      // Warm up the audio subsystem with a 10ms silent buffer so the first real AI
      // audio chunk doesn't cause a click or pop from a cold audio engine start
      const warmUpBuf = audioCtx.createBuffer(1, Math.ceil(audioCtx.sampleRate * 0.01), audioCtx.sampleRate);
      const warmUpSrc = audioCtx.createBufferSource();
      warmUpSrc.buffer = warmUpBuf;
      warmUpSrc.connect(audioCtx.destination);
      warmUpSrc.start();

      // Keep the AudioContext engine active during the 1-4s greeting gap so it
      // never auto-suspends before Gemini's first audio chunk arrives. iOS
      // suspends contexts producing literal silence — a tiny non-zero gain
      // (1e-7, well below human hearing) keeps the engine flagged as active.
      const keepAliveOsc = audioCtx.createOscillator();
      const keepAliveGain = audioCtx.createGain();
      keepAliveGain.gain.setValueAtTime(0.0000001, audioCtx.currentTime);
      keepAliveOsc.connect(keepAliveGain);
      keepAliveGain.connect(audioCtx.destination);
      keepAliveOsc.start();
      keepAliveOscRef.current = keepAliveOsc;

      const masterGain = audioCtx.createGain();
      masterGain.gain.value = 1;
      // AI-side analyser sits between masterGain and destination. fftSize=512 gives
      // 256 frequency bins — enough resolution for a smooth orb pulse without
      // wasting CPU. AnalyserNode is pass-through; audio reaches speakers unchanged.
      const aiAnalyser = audioCtx.createAnalyser();
      aiAnalyser.fftSize = 512;
      // 0.85 — high smoothing so the per-bin frequency data glides between
      // frames at the Web Audio level. The VoiceOrb's wave-bar rAF loop
      // applies an additional JS-side exponential smoothing on top of this,
      // and the bars themselves have a 60 ms CSS transition. Three layers
      // of easing produce the buttery "voice envelope" feel that matches
      // the Replit fork. Was 0.6 — felt too jumpy on rapid syllables.
      aiAnalyser.smoothingTimeConstant = 0.85;
      masterGain.connect(aiAnalyser);
      aiAnalyser.connect(audioCtx.destination);
      aiAnalyserRef.current = aiAnalyser;
      masterGainRef.current = masterGain;

      // iOS-safe AI audio level probe. WebKit's AnalyserNode returns zero
      // bytes from getByteFrequencyData on iPhones often enough that the
      // VoiceOrb wave bars stay flat during ai-speaking — even though
      // Aria's voice plays through the chain just fine. Tap masterGain with
      // a ScriptProcessor that runs in plain JS, compute RMS of each
      // playback buffer, and stash a normalised value in aiAudioLevelRef
      // for VoiceOrb's rAF to read as a fallback. Silent gain (0) keeps
      // the probe alive without doubling the audio at the speakers.
      // 1024-sample buffer at the typical 24kHz playback rate ≈ 43 ms,
      // so the ref refreshes ~23 Hz — adequate for a smooth bar pulse
      // when combined with the JS-side smoothing already in VoiceOrb.
      if (!IS_LOW_END) {
        const aiProbe = audioCtx.createScriptProcessor(1024, 1, 1);
        const aiProbeSilentGain = audioCtx.createGain();
        aiProbeSilentGain.gain.value = 0;
        masterGain.connect(aiProbe);
        aiProbe.connect(aiProbeSilentGain);
        aiProbeSilentGain.connect(audioCtx.destination);
        aiProbe.onaudioprocess = (e) => {
          const input = e.inputBuffer.getChannelData(0);
          let sumSq = 0;
          for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
          const rms = Math.sqrt(sumSq / input.length);
          aiAudioLevelRef.current = Math.min(1, rms / 0.18);
        };
        aiProbeRef.current = aiProbe;
        aiProbeSilentGainRef.current = aiProbeSilentGain;
      }

      // Fix 1: mic source connects ONLY to the processing chain — NOT to destination
      const source = audioCtx.createMediaStreamSource(stream);
      sourceNodeRef.current = source;

      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyserRef.current = analyser;
      source.connect(analyser);

      // iOS Safari (and Chrome-on-iOS, which is forced to WebKit) only refreshes
      // an AnalyserNode's frequency data when the node is on a path actively
      // pulled by audioCtx.destination. Feeding into a ScriptProcessorNode does
      // NOT count as a pull on iOS — ScriptProcessor runs its own JS-driven
      // loop, so WebKit treats the analyser as orphaned and getByteFrequencyData
      // returns all-zero bytes. Result: micVolumeRef stays at 0 and the mic-bars
      // visualiser is frozen on iPhones. Fix: give the analyser its own silent
      // branch directly to destination, in parallel with the processing chain.
      // AnalyserNode is pass-through and outputs may fan out to multiple
      // consumers, so the existing analyser → processor → ... chain is unchanged.
      const analyserSilentGain = audioCtx.createGain();
      analyserSilentGain.gain.value = 0;
      analyser.connect(analyserSilentGain);
      analyserSilentGain.connect(audioCtx.destination);

      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      processorRef.current = processor;
      analyser.connect(processor);
      // Fix 1 cont: route processor through a silent gain so Chrome keeps it alive
      //             but mic audio is never sent to speakers
      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;
      processor.connect(silentGain);
      silentGain.connect(audioCtx.destination);

      let isSpeaking = false;
      let silenceFrames = 0;
      let speechFrameCount = 0;
      // Counts consecutive above-threshold frames inside an open activity
      // window. Drives the sticky-silence debounce below — see
      // NOISE_SPIKE_TOLERANCE for the why.
      let consecutiveAboveThreshold = 0;
      // Counts consecutive above-threshold frames BEFORE activityStart fires.
      // Drives the leading-edge debounce — see MIN_START_FRAMES.
      let consecutiveAboveBeforeStart = 0;
      // Peak RMS observed during a pre-start accumulation. Logged when a run
      // of pre-start frames is rejected as noise so we can tell, after the
      // fact, how loud the spurious spike was.
      let peakRmsDuringStart = 0;
      let rmsUpdateCounter = 0;
      // SPEECH_THRESHOLD is now per-session-calibrated — see useCalibration
      // and CalibrateMicModal. The user runs a 2 s ambient-RMS baseline
      // before each session, threshold = clamp(p95 * 2.5, 0.008, 0.04).
      // Floor 0.008 = the long-standing tuned value for the maintainer's
      // Realtek headset (noise floor 0.010-0.015 RMS, with the 0.008
      // threshold sitting just below it and NOISE_SPIKE_TOLERANCE absorbing
      // single-frame mic-floor blips). Ceiling 0.04 prevents a noisy room
      // from pushing the threshold so high that real speech can't cross.
      // NOTE: the actual threshold used per-frame is `adaptiveThreshold`
      // computed inside onaudioprocess — it can drift upward mid-session if
      // ambient noise increases (Phase 1 adaptive noise floor).
      // Leading-edge debounce: number of consecutive above-threshold frames
      // required BEFORE activityStart fires. Without this, a single noise
      // spike from the mic floor (Realtek arrays: 0.010-0.015 RMS) opens an
      // activity window with no real speech inside, sends activityStart to
      // Gemini, holds Gemini's response for the 1.7s it takes the empty
      // window to time out, and repeats — Gemini ends up never replying.
      //
      // 2 frames ≈ 84ms at 48kHz/2048 buffer. Reduced 3 → 2 on 2026-04-29
      // after head-to-head feel comparison with the Replit fork (which fires
      // activityStart on frame 1 and feels noticeably snappier). Production
      // diagnostic data showed the noise we actually need to reject is always
      // single-frame — never two consecutive — so 2 still filters every
      // observed noise pattern while saving ~42ms per turn. Real speech onset
      // (200ms+) trivially clears 2 frames. We still lose the first ~84ms of
      // audio server-side (dropped while !inActivityWindow until promotion),
      // which is the leading edge of the first syllable — imperceptible.
      //
      // CRITICAL distinction from the old MIN_SPEECH_FRAMES gate (which
      // caused a deadlock and was deliberately removed): that gate prevented
      // activityEnd from firing if not enough speech accumulated. THIS gate
      // only delays activityStart. The "activityEnd MUST eventually fire on
      // silence" guarantee is unaffected — once activityStart fires, the
      // existing silence-counter logic runs untouched.
      const MIN_START_FRAMES = 2;
      // ── Phase 4: Frame interval measurement ──────────────────────────────
      // Measure actual ms/frame on first 10 callbacks. If browser delivers
      // frames significantly faster/slower than the expected ~42ms (48kHz/2048),
      // apply a correction factor to silence thresholds so the effective
      // silence DURATION stays constant across browsers/sample rates.
      let frameCalibrationCount = 0;
      let lastFrameTimeMs = 0;
      let frameIntervalSum = 0;
      let frameScaleFactor = 1; // 1.0 = no correction needed
      const EXPECTED_FRAME_MS = 42;

      // ── Phase 1: Adaptive noise floor tracking ─────────────────────────
      // Slowly adapts threshold upward if ambient noise increases mid-session
      // (e.g., fan turns on). Only drifts during proven silence. Never drops
      // below the calibrated value — can only make VAD MORE conservative.
      let adaptiveNoiseFloor = speechThresholdRef.current / 2.5; // initial estimate from calibration
      let adaptiveThreshold = speechThresholdRef.current;
      const ADAPTIVE_FLOOR = 0.008;
      const ADAPTIVE_CEIL = 0.04;
      const ADAPTIVE_SAFETY_MULT = 2.5;

      // ── Phase 3: Echo onset detection ──────────────────────────────────
      // After echo grace expires, track whether first above-threshold frames
      // show a DECAYING pattern (echo) vs RISING pattern (real speech).
      // Echo: speaker bleed fades out. Speech: voice onset ramps up.
      let postAiOnsetRms: number[] = [];
      let postAiOnsetWindow = false; // true for first 500ms after echo grace
      let postAiGraceEndedAt = 0;

      // ── Phase 2: Spurious-start detection ──────────────────────────────
      // Track very-short-speech turns. If too many fire without meaningful
      // speech, the environment is too noisy for energy VAD.
      let spuriousStartCount = 0;
      let sessionStartTime = Date.now();

      let prevBargeInActive = false;
      let suppressedFrameCount = 0;
      // Diagnostic counter: drives a sampled in-window RMS log so we can see
      // whether sustained speech is actually being detected during a session
      // without flooding the console at 24 frames/sec. Reset whenever
      // isSpeaking transitions back to false.
      let vadFrameLogCounter = 0;

      // Shared between processor.onaudioprocess (writer) and updateVolume rAF
      // (reader). Used as an iOS Safari fallback for the mic visualiser —
      // see the comment in updateVolume below for why. Normalised so a typical
      // speaking RMS (~0.04-0.06) hits ~1.0; the orb's pulse formula
      // `1 + micVolume * 0.35` is calibrated for that range.
      let micRmsNormalized = 0;

      processor.onaudioprocess = (e) => {
        if (!callbacksRef.current.isWsOpen()) return;

        // Phase 4: measure frame interval on first 10 callbacks
        if (frameCalibrationCount < 10) {
          const nowPerf = performance.now();
          if (lastFrameTimeMs > 0) {
            frameIntervalSum += nowPerf - lastFrameTimeMs;
          }
          lastFrameTimeMs = nowPerf;
          frameCalibrationCount++;
          if (frameCalibrationCount === 10) {
            const measuredFrameMs = frameIntervalSum / 9;
            if (measuredFrameMs > 55 || measuredFrameMs < 30) {
              frameScaleFactor = EXPECTED_FRAME_MS / measuredFrameMs;
              console.log(`VAD frame correction — measured: ${measuredFrameMs.toFixed(1)}ms/frame, scale: ${frameScaleFactor.toFixed(2)}`);
            } else if (import.meta.env.DEV) {
              console.log(`VAD frame interval OK — ${measuredFrameMs.toFixed(1)}ms/frame`);
            }
          }
        }

        if (isAiSpeakingRef.current) return;
        const now = Date.now();
        const timeSinceAiSpoke = now - lastAiSpokeAtRef.current;
        // Post-AI-speech echo grace window. On laptop speakers, the AI's
        // audio tail keeps emitting for 50-350ms after our playback chain
        // reports done (varies by hardware/room). Without this gate, the
        // bleed crosses SPEECH_THRESHOLD and fires a phantom activityStart.
        // 300ms covers the 95th percentile of echo tails across tested
        // hardware. Total onset delay: 300ms + MIN_START_FRAMES (84ms) =
        // 384ms — within natural turn-taking gap. Unaffected on headphones.
        if (timeSinceAiSpoke < 300) return;
        // Phase 3: mark echo onset detection window (300ms-800ms after AI stopped)
        if (timeSinceAiSpoke < 800 && !isSpeaking) {
          if (!postAiOnsetWindow) {
            postAiOnsetWindow = true;
            postAiGraceEndedAt = now;
            postAiOnsetRms = [];
          }
        } else {
          postAiOnsetWindow = false;
        }

        const input = e.inputBuffer.getChannelData(0);

        // Compute RMS for client-side activity detection
        let sumSq = 0;
        for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
        const rms = Math.sqrt(sumSq / input.length);

        // Mirror the RMS into the shared normalised-volume slot for the
        // visualiser fallback (see updateVolume below). 0.05 saturates a touch
        // earlier than the previous 0.06 so a normal speaking voice on iPhone
        // (RMS ~0.03) produces a visibly pumping orb instead of a tepid one;
        // whispers still register as a small pulse and shouting still caps
        // cleanly at 1.0.
        micRmsNormalized = Math.min(1, rms / 0.05);

        // Update debug RMS display ~10 times/sec (every 2 frames ≈ 100ms)
        rmsUpdateCounter++;
        if (rmsUpdateCounter % 2 === 0) {
          setMicRmsDebug(rms);
        }

        // Phase 1: adaptive noise floor — drift threshold upward if ambient
        // increases mid-session (fan, AC, traffic). Only updates during
        // proven silence (not speaking, well past AI audio).
        if (!isSpeaking && timeSinceAiSpoke > 1000) {
          adaptiveNoiseFloor = adaptiveNoiseFloor * 0.997 + rms * 0.003;
          const newThreshold = Math.max(ADAPTIVE_FLOOR, Math.min(ADAPTIVE_CEIL, adaptiveNoiseFloor * ADAPTIVE_SAFETY_MULT));
          // Only drift UP (more conservative). Never drop below calibrated value.
          if (newThreshold > speechThresholdRef.current) {
            adaptiveThreshold = newThreshold;
          } else {
            adaptiveThreshold = speechThresholdRef.current;
          }
        }
        const SPEECH_THRESHOLD = adaptiveThreshold;

        // Phase 4: apply frame scale factor to silence threshold
        const scaledSilenceFrames = Math.round(silenceFramesRef.current * frameScaleFactor);

        if (needsSpeechStateResetRef.current) {
          needsSpeechStateResetRef.current = false;
          isSpeaking = false;
          silenceFrames = 0;
          speechFrameCount = 0;
          consecutiveAboveThreshold = 0;
          consecutiveAboveBeforeStart = 0;
          peakRmsDuringStart = 0;
        }

        if (!isBargeInActiveRef.current) {
          if (rms > SPEECH_THRESHOLD) {
            if (!isSpeaking) {
              // Phase 3: echo onset detection. If we're in the post-AI onset
              // window (300-800ms after AI stopped), check if above-threshold
              // frames show a DECAYING pattern (echo fading out). Real speech
              // onset RISES. If 3+ consecutive frames decay, it's echo — skip.
              if (postAiOnsetWindow) {
                postAiOnsetRms.push(rms);
                if (postAiOnsetRms.length >= 3) {
                  const isDecaying = postAiOnsetRms.every(
                    (v, i) => i === 0 || v <= postAiOnsetRms[i - 1] * 1.05
                  );
                  if (isDecaying) {
                    if (import.meta.env.DEV) {
                      console.log("VAD echo suppressed — decaying RMS pattern:", postAiOnsetRms.map(v => v.toFixed(4)).join(", "));
                    }
                    postAiOnsetRms = [];
                    consecutiveAboveBeforeStart = 0;
                    peakRmsDuringStart = 0;
                    // Skip this frame — don't count toward activityStart
                    // Fall through to binary send below
                  } else {
                    // Rising or mixed pattern — real speech. Clear window and proceed.
                    postAiOnsetWindow = false;
                  }
                }
                if (postAiOnsetWindow) {
                  // Still evaluating — don't advance activityStart counters yet
                } else {
                  consecutiveAboveBeforeStart++;
                }
              } else {
                consecutiveAboveBeforeStart++;
              }
              if (rms > peakRmsDuringStart) peakRmsDuringStart = rms;
              if (consecutiveAboveBeforeStart >= MIN_START_FRAMES) {
                isSpeaking = true;
                // Count the qualifying frames toward speechFrameCount so the
                // diagnostic ACTIVITY END log reflects what the user actually
                // produced — even though those leading frames didn't reach
                // Gemini (server drops audio while !inActivityWindow).
                speechFrameCount = consecutiveAboveBeforeStart;
                silenceFrames = 0;
                consecutiveAboveThreshold = 0;
                consecutiveAboveBeforeStart = 0;
                peakRmsDuringStart = 0;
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
                callbacksRef.current.onActivityStart();
              }
              // else: still tentatively noise. activityStart held; if rms
              //       drops below threshold before MIN_START_FRAMES is hit,
              //       the noise-rejection branch below logs and resets.
            } else {
              // Already inside an open activity window — above-threshold = speech.
              speechFrameCount++;
              silenceFrames = 0;
              consecutiveAboveThreshold = 0;
            }
          } else {
            // RMS below threshold this frame.
            if (!isSpeaking) {
              // Idle. If we had a pre-start run that didn't reach
              // MIN_START_FRAMES, that run was noise — log it for visibility
              // and reset. activityStart never fired, so there's nothing
              // else to clean up.
              if (consecutiveAboveBeforeStart > 0) {
                if (import.meta.env.DEV) {
                  console.log(
                    `VAD NOISE REJECTED — peak rms: ${peakRmsDuringStart.toFixed(4)} frames: ${consecutiveAboveBeforeStart}`
                  );
                }
                consecutiveAboveBeforeStart = 0;
                peakRmsDuringStart = 0;
              }
            } else {
              // In-window silence. Count toward activityEnd threshold.
              silenceFrames++;
              if (silenceFrames >= scaledSilenceFrames) {
                const speechFramesAtEnd = speechFrameCount;
                if (speechFramesAtEnd < 4) {
                  spuriousStartCount++;
                  if (spuriousStartCount >= 4 && (Date.now() - sessionStartTime < 90000)) {
                    callbacksRef.current.onVadFallbackNeeded?.();
                  }
                }
                isSpeaking = false;
                silenceFrames = 0;
                speechFrameCount = 0;
                consecutiveAboveThreshold = 0;
                consecutiveAboveBeforeStart = 0;
                peakRmsDuringStart = 0;
                fluencySignalsRef.current.lastActivityEndMs = Date.now();
                if (import.meta.env.DEV) {
                  console.log("ACTIVITY END — silence:", scaledSilenceFrames, "speech:", speechFramesAtEnd, "adaptiveThreshold:", adaptiveThreshold.toFixed(4));
                }
                callbacksRef.current.onActivityEnd();
              }
            }
          }

          // Diagnostic: while we're inside an open activity window, log a
          // sampled RMS + counter snapshot every ~20 frames (~840ms). Resets
          // when isSpeaking flips back to false. DEV-only — in production the
          // counter still advances (cheap) but the formatted log line is
          // skipped, since printing through console at 24 frames/sec was
          // measurably stealing main-thread time from the audio + WS callbacks.
          if (isSpeaking) {
            vadFrameLogCounter++;
            if (import.meta.env.DEV && vadFrameLogCounter % 20 === 0) {
              console.log(
                `VAD FRAME — rms: ${rms.toFixed(4)} speechFrames: ${speechFrameCount} silenceFrames: ${silenceFrames}`
              );
            }
          } else {
            vadFrameLogCounter = 0;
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
          callbacksRef.current.isWsOpen() &&
          sessionActiveRef.current &&
          !isAiSpeakingRef.current
        ) {
          const downsampled = downsampleBuffer(input, audioCtx.sampleRate, 16000);
          const int16Data = new Int16Array(downsampled.length);
          for (let i = 0; i < downsampled.length; i++) {
            const s = Math.max(-1, Math.min(1, downsampled[i]));
            int16Data[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
          }
          callbacksRef.current.onMicAudioFrame(int16Data.buffer);
        }
      };

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      const aiDataArray = new Uint8Array(aiAnalyser.frequencyBinCount);
      // Last values pushed into React — used to skip setState calls that wouldn't
      // change anything visible. The orb easing handles the gaps; rendering the
      // full chain (motion springs + 6 ring components) every 16 ms when the
      // value is barely moving was wasted main-thread time and was suspected of
      // delaying WebSocket pong handling on slower devices. 0.02 is the smallest
      // change that produces a visible orb scale shift.
      let lastMicVol = 0;
      let lastAiVol = 0;
      const RENDER_THRESHOLD = 0.02;
      // JS-side exponential smoothing on the chosen mic-volume signal. On PC
      // the FFT path already updates every rAF and is smooth on its own, so
      // this is a barely-perceptible extra easing. The reason it's here is
      // iOS: the RMS fallback only refreshes ~23 Hz (one ScriptProcessor
      // buffer ≈ 43 ms at 48 kHz), so the rAF reads the same value for 2-3
      // frames in a row before it jumps — a stair-stepped, jittery pulse.
      // Smoothing fills in the gaps so the visualiser glides between
      // updates instead of snapping. 0.6 weight on previous = ~24 ms time
      // constant at 60 fps, plenty to bridge RMS gaps without making the
      // orb feel laggy.
      let smoothedMicVol = 0;

      const updateVolume = () => {
        // Chrome auto-suspends AudioContext when audio output goes idle.
        // Resume it every frame so the analyser and onaudioprocess keep working.
        if (audioCtx.state === "suspended") {
          audioCtx.resume().catch(() => { /* resume requires gesture */ });
        }
        analyser.getByteFrequencyData(dataArray);
        const avg = dataArray.reduce((sum, v) => sum + v, 0) / dataArray.length;
        const fftNormalized = Math.min(1, avg / 80);
        // iOS Safari / Chrome-on-iOS fallback. WebKit's MediaStreamSource →
        // AnalyserNode pipeline is broken in subtle ways: even with a parallel
        // silent path to destination, getByteFrequencyData() frequently returns
        // all-zero or near-zero data while audio is actually flowing, and
        // intermittently flickers between zero and a real value. That made the
        // VoiceOrb pulse stay flat on iPhone, and the mic-bars stutter when it
        // *did* briefly update. The RMS we compute every frame in onaudioprocess
        // (used for VAD) is rock-solid cross-platform — it's plain JS over
        // PCM samples, no analyser internals involved. Take whichever signal
        // is louder so working browsers keep the FFT's responsiveness while
        // iOS gets a real, stable value from RMS.
        const rawNormalized = Math.max(fftNormalized, micRmsNormalized);
        smoothedMicVol = smoothedMicVol * 0.6 + rawNormalized * 0.4;
        const normalized = smoothedMicVol;
        // Always write the ref — every frame, no threshold. Cheap (single
        // number assignment) and what the screens' rAF-driven mic-bars read
        // for 60-fps DOM mutation without going through React.
        micVolumeRef.current = normalized;
        if (Math.abs(normalized - lastMicVol) >= RENDER_THRESHOLD || (normalized === 0 && lastMicVol !== 0)) {
          lastMicVol = normalized;
          setMicVolume(normalized);
        }

        // Sample Aria's outgoing audio. The full bin range is biased toward low
        // frequencies for speech; clipping to bins 4..80 removes the DC/sub-bass
        // smear without losing intelligibility. 60 is the empirical scale that
        // hits ~1.0 at typical TTS levels.
        let nextAi: number;
        if (isAiSpeakingRef.current) {
          aiAnalyser.getByteFrequencyData(aiDataArray);
          let sum = 0;
          let count = 0;
          for (let i = 4; i < Math.min(80, aiDataArray.length); i++) {
            sum += aiDataArray[i];
            count++;
          }
          const aiAvg = count > 0 ? sum / count : 0;
          nextAi = Math.min(1, aiAvg / 60);
        } else {
          // Decay smoothly when she stops; avoids a hard cut to 0 at turn end.
          nextAi = lastAiVol * 0.85;
          if (nextAi < 0.01) nextAi = 0;
        }
        if (Math.abs(nextAi - lastAiVol) >= RENDER_THRESHOLD || (nextAi === 0 && lastAiVol !== 0)) {
          lastAiVol = nextAi;
          setAiVolume(nextAi);
        }

        animFrameRef.current = requestAnimationFrame(updateVolume);
      };

      // Capture capability snapshot for telemetry. Read once at session
      // start — none of these change mid-session.
      const micSettings = micTrack?.getSettings();
      diagnosticsRef.current = {
        audioContextRequested: 16000,
        audioContextSampleRate: audioCtx.sampleRate,
        micSampleRate: typeof micSettings?.sampleRate === "number" ? micSettings.sampleRate : null,
        channelCount: typeof micSettings?.channelCount === "number" ? micSettings.channelCount : null,
        autoGainControl: typeof micSettings?.autoGainControl === "boolean" ? micSettings.autoGainControl : null,
        echoCancellation: typeof micSettings?.echoCancellation === "boolean" ? micSettings.echoCancellation : null,
        noiseSuppression: typeof micSettings?.noiseSuppression === "boolean" ? micSettings.noiseSuppression : null,
        audioWorkletSupported: typeof audioCtx.audioWorklet !== "undefined",
        isIos: IS_IOS,
      };
      sessionStartedAtRef.current = Date.now();

      sessionActiveRef.current = true;
      isMicActiveRef.current = true;
      animFrameRef.current = requestAnimationFrame(updateVolume);
    },
    []
  );

  // Resume AudioContext on any user interaction — browsers auto-suspend it
  // when there is no audio output, which kills mic capture.
  // Also handles iOS-specific "interrupted" state (call/alarm/Siri) the same
  // way as "suspended" — both need a user gesture to resume on iOS.
  useEffect(() => {
    const resume = () => {
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      if (ctx.state === "suspended" || (ctx.state as string) === "interrupted") {
        ctx.resume().catch(() => { /* resume requires gesture */ });
      }
    };
    document.addEventListener("click", resume);
    document.addEventListener("touchend", resume);
    // When the user returns to a backgrounded tab on mobile, the AudioContext
    // is almost always suspended/interrupted. The visibility event itself is
    // not a user gesture, so resume() will fail on iOS — but we surface
    // showAudioPrompt below via the statechange listener so the user sees a
    // tap-to-resume button immediately on return.
    const onVisible = () => {
      if (document.visibilityState === "visible") resume();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("click", resume);
      document.removeEventListener("touchend", resume);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return {
    startAudio,
    stopAudio,
    enqueueAiAudio,
    stopAiAudio,
    resumeAudio,
    handleTurnComplete,
    startBargeIn,
    endBargeIn,
    micVolume,
    aiVolume,
    micRmsDebug,
    showAudioPrompt,
    setShowAudioPrompt,
    isAiSpeakingRef,
    sessionActiveRef,
    isMicActiveRef,
    isBargeInActiveRef,
    fluencySignalsRef,
    micVolumeRef,
    aiAnalyserRef,
    aiAudioLevelRef,
    getAiAudioLevel,
    resetFluencySignals,
    diagnosticsRef,
    sessionStartedAtRef,
  };
}

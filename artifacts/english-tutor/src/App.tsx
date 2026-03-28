import { useEffect, useRef, useState, useCallback } from "react";

type SessionState = "idle" | "connecting" | "ready" | "listening" | "ai-speaking" | "error";

const WS_PATH = "/ws/gemini-live";
const SILENCE_THRESHOLD_MS = 600;
const SPEECH_VOLUME_THRESHOLD = 0.08;

function getWsUrl(): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${WS_PATH}`;
}

function base64ToFloat32Array(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer as ArrayBuffer);
  const buf = new ArrayBuffer(int16.length * 4);
  const float32 = new Float32Array(buf);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768.0;
  }
  return float32;
}

export default function App() {
  const [sessionState, setSessionState] = useState<SessionState>("idle");
  const [statusText, setStatusText] = useState("Press 'Start Training' to begin");
  const [micVolume, setMicVolume] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const aiAudioQueueRef = useRef<AudioBuffer[]>([]);
  const currentAiSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const isAiSpeakingRef = useRef(false);
  const isMicActiveRef = useRef(false);
  const animFrameRef = useRef<number>(0);
  const sessionActiveRef = useRef(false);

  // VAD state
  const lastSpeechTimeRef = useRef<number>(0);
  const userHasSpokenRef = useRef(false);
  const vadTurnSentRef = useRef(false);

  // Immediately silence all AI audio — cuts via GainNode (zero-latency) then clears queue
  const stopAiAudio = useCallback(() => {
    // Ramp gain to 0 immediately to avoid clicks, then kill the source
    if (masterGainRef.current) {
      masterGainRef.current.gain.cancelScheduledValues(0);
      masterGainRef.current.gain.setValueAtTime(0, 0);
    }
    if (currentAiSourceRef.current) {
      try { currentAiSourceRef.current.stop(); } catch {}
      currentAiSourceRef.current = null;
    }
    aiAudioQueueRef.current = [];
    isAiSpeakingRef.current = false;
  }, []);

  const playNextAiChunk = useCallback(() => {
    if (!audioCtxRef.current || !masterGainRef.current || aiAudioQueueRef.current.length === 0) {
      if (isAiSpeakingRef.current) {
        isAiSpeakingRef.current = false;
        if (isMicActiveRef.current) {
          setSessionState("listening");
          setStatusText("Listening...");
        }
      }
      return;
    }

    // Restore gain before playing
    masterGainRef.current.gain.setValueAtTime(1, 0);

    const buffer = aiAudioQueueRef.current.shift()!;
    const source = audioCtxRef.current.createBufferSource();
    source.buffer = buffer;
    source.connect(masterGainRef.current);
    currentAiSourceRef.current = source;
    source.onended = () => {
      currentAiSourceRef.current = null;
      playNextAiChunk();
    };
    source.start();
  }, []);

  const enqueueAiAudio = useCallback(
    (base64Data: string) => {
      if (!audioCtxRef.current) return;
      const float32 = base64ToFloat32Array(base64Data);
      const buffer = audioCtxRef.current.createBuffer(1, float32.length, 24000);
      buffer.copyToChannel(float32, 0);
      aiAudioQueueRef.current.push(buffer);

      if (!isAiSpeakingRef.current) {
        isAiSpeakingRef.current = true;
        // Reset VAD so the next user turn starts fresh
        userHasSpokenRef.current = false;
        vadTurnSentRef.current = false;
        setSessionState("ai-speaking");
        setStatusText("AI is speaking...");
        playNextAiChunk();
      }
    },
    [playNextAiChunk]
  );

  const stopSession = useCallback((showError?: { message: string }) => {
    sessionActiveRef.current = false;
    isMicActiveRef.current = false;

    stopAiAudio();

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
    if (showError) {
      setSessionState("error");
      setStatusText(showError.message);
    } else {
      setSessionState("idle");
      setStatusText("Press 'Start Training' to begin");
    }
  }, [stopAiAudio]);

  const handleMessage = useCallback(
    (event: MessageEvent) => {
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(event.data as string); } catch { return; }

      const type = msg.type as string;
      if (type === "ready") {
        setSessionState("listening");
        setStatusText("Listening...");
      } else if (type === "audio") {
        enqueueAiAudio(msg.data as string);
      } else if (type === "turnComplete") {
        if (!isAiSpeakingRef.current || aiAudioQueueRef.current.length === 0) {
          isAiSpeakingRef.current = false;
          if (isMicActiveRef.current) {
            setSessionState("listening");
            setStatusText("Listening...");
          }
        }
      } else if (type === "error") {
        stopSession({ message: `Error: ${msg.message as string}` });
      }
    },
    [enqueueAiAudio, stopSession]
  );

  const startSession = useCallback(async () => {
    try {
      setSessionState("connecting");
      setStatusText("Connecting...");

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { sampleRate: 16000, channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      mediaStreamRef.current = stream;

      const audioCtx = new AudioContext({ sampleRate: 16000 });
      audioCtxRef.current = audioCtx;

      // Master gain node — set to 0 for instant AI audio kill on barge-in
      const masterGain = audioCtx.createGain();
      masterGain.gain.value = 1;
      masterGain.connect(audioCtx.destination);
      masterGainRef.current = masterGain;

      const source = audioCtx.createMediaStreamSource(stream);
      sourceNodeRef.current = source;

      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyserRef.current = analyser;
      source.connect(analyser);

      // 2048-sample buffer = ~128ms at 16kHz — frequent enough for low latency
      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      processorRef.current = processor;
      analyser.connect(processor);
      processor.connect(audioCtx.destination);

      const ws = new WebSocket(getWsUrl());
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      ws.onopen = () => setStatusText("Setting up AI session...");
      ws.onmessage = handleMessage;
      ws.onerror = () => stopSession({ message: "Connection error — please try again" });
      ws.onclose = (e) => {
        if (e.code !== 1000 && sessionActiveRef.current) {
          stopSession({ message: `Disconnected (${e.code}) — please try again` });
        }
      };

      processor.onaudioprocess = (e) => {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
        if (isAiSpeakingRef.current) return;

        const input = e.inputBuffer.getChannelData(0);
        const int16 = new Int16Array(input.length);
        for (let i = 0; i < input.length; i++) {
          int16[i] = Math.max(-32768, Math.min(32767, Math.round(input[i] * 32767)));
        }
        wsRef.current.send(int16.buffer);
      };

      const dataArray = new Uint8Array(analyser.frequencyBinCount);

      const updateVolume = () => {
        analyser.getByteFrequencyData(dataArray);
        const avg = dataArray.reduce((sum, v) => sum + v, 0) / dataArray.length;
        const normalized = Math.min(1, avg / 80);
        setMicVolume(normalized);

        const now = performance.now();

        if (!isAiSpeakingRef.current) {
          if (normalized > SPEECH_VOLUME_THRESHOLD) {
            // User is speaking — update last-speech timestamp, mark as spoken
            lastSpeechTimeRef.current = now;
            userHasSpokenRef.current = true;
            vadTurnSentRef.current = false;
          } else if (
            userHasSpokenRef.current &&
            !vadTurnSentRef.current &&
            now - lastSpeechTimeRef.current >= SILENCE_THRESHOLD_MS
          ) {
            // 600ms of silence after user spoke — signal turn complete to Gemini
            vadTurnSentRef.current = true;
            if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
              wsRef.current.send(JSON.stringify({ type: "turnComplete" }));
            }
          }
        }

        // Barge-in: user speaks loudly while AI is playing → instant local kill
        if (isAiSpeakingRef.current && normalized > 0.15) {
          stopAiAudio();
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: "interrupt" }));
          }
          setSessionState("listening");
          setStatusText("Listening...");
        }

        animFrameRef.current = requestAnimationFrame(updateVolume);
      };

      sessionActiveRef.current = true;
      isMicActiveRef.current = true;
      animFrameRef.current = requestAnimationFrame(updateVolume);
    } catch (err) {
      stopSession({ message: `Failed to start: ${err instanceof Error ? err.message : "Unknown error"}` });
    }
  }, [handleMessage, stopAiAudio, stopSession]);

  useEffect(() => {
    return () => { stopSession(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isActive = sessionState !== "idle" && sessionState !== "error";
  const pulseScale = isActive ? (sessionState === "ai-speaking" ? 1.15 : 1 + micVolume * 0.35) : 1;

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 relative overflow-hidden">
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl" />
        <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-violet-600/10 rounded-full blur-3xl" />
      </div>

      <div className="relative z-10 flex flex-col items-center gap-10 px-6 text-center max-w-md">
        <div className="space-y-2">
          <h1 className="text-4xl font-bold text-white tracking-tight">AI English Tutor</h1>
          <p className="text-indigo-300 text-sm">Real-time voice conversation powered by Gemini</p>
        </div>

        <div className="relative flex items-center justify-center w-52 h-52">
          {isActive && [0, 1, 2].map((i) => (
            <div
              key={i}
              className="absolute rounded-full border border-indigo-400/30"
              style={{
                width: `${130 + i * 30}px`,
                height: `${130 + i * 30}px`,
                animation: `ping ${1.2 + i * 0.4}s cubic-bezier(0, 0, 0.2, 1) infinite`,
                animationDelay: `${i * 0.2}s`,
                opacity: 0.4 - i * 0.1,
              }}
            />
          ))}

          <div
            className="relative flex items-center justify-center"
            style={{ width: "120px", height: "120px", transform: `scale(${pulseScale})`, transition: "transform 0.08s ease-out" }}
          >
            <div className={`w-full h-full rounded-full flex items-center justify-center shadow-2xl ${
              sessionState === "ai-speaking" ? "bg-gradient-to-br from-violet-500 to-indigo-600"
              : sessionState === "listening" ? "bg-gradient-to-br from-emerald-500 to-teal-600"
              : sessionState === "connecting" ? "bg-gradient-to-br from-amber-500 to-orange-600"
              : sessionState === "error" ? "bg-gradient-to-br from-red-500 to-rose-600"
              : "bg-gradient-to-br from-slate-600 to-slate-700"
            }`}>
              {sessionState === "idle" && (
                <svg className="w-12 h-12 text-slate-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
                </svg>
              )}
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
              {sessionState === "error" && (
                <svg className="w-12 h-12 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                </svg>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-indigo-200 text-sm min-h-[1.5rem] transition-all duration-300">{statusText}</p>
          {isActive && (
            <div className="flex gap-1 items-center justify-center h-6">
              {Array.from({ length: 20 }).map((_, i) => (
                <div key={i} className="w-0.5 rounded-full bg-indigo-400"
                  style={{ height: `${4 + micVolume * 20}px`, opacity: 0.4 + micVolume * 0.6, transition: "height 0.08s ease-out, opacity 0.08s ease-out" }}
                />
              ))}
            </div>
          )}
        </div>

        <div className="flex gap-3">
          {!isActive ? (
            <button onClick={startSession}
              className="px-8 py-3.5 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-full shadow-lg shadow-indigo-900/50 transition-all duration-200 active:scale-95 focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:ring-offset-2 focus:ring-offset-slate-900">
              Start Training
            </button>
          ) : (
            <button onClick={() => stopSession()}
              className="px-8 py-3.5 bg-slate-700 hover:bg-slate-600 text-white font-semibold rounded-full shadow-lg transition-all duration-200 active:scale-95 focus:outline-none focus:ring-2 focus:ring-slate-400 focus:ring-offset-2 focus:ring-offset-slate-900">
              End Session
            </button>
          )}
        </div>

        {sessionState === "listening" && <p className="text-xs text-indigo-400/70">Speak naturally — pause to send, interrupt to barge in</p>}
        {sessionState === "ai-speaking" && <p className="text-xs text-violet-400/70">Speak to interrupt the AI instantly</p>}
        {sessionState === "error" && <p className="text-xs text-red-400/70">{statusText}</p>}
      </div>

      <style>{`
        @keyframes wave { 0%, 100% { transform: scaleY(0.3); } 50% { transform: scaleY(1); } }
        @keyframes ping { 0% { transform: scale(1); opacity: 0.4; } 75%, 100% { transform: scale(1.3); opacity: 0; } }
      `}</style>
    </div>
  );
}

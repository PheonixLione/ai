import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";

// Default fallback threshold — same value the pipeline shipped with for
// 6+ months, tuned for the maintainer's Realtek mic floor. Used until the
// user calibrates, and as the floor of the calibrated value so quiet
// machines don't end up with a too-low threshold that breath would cross.
export const DEFAULT_SPEECH_THRESHOLD = 0.008;

const FLOOR = 0.008;
const CEIL = 0.04;
const SAFETY_MULT = 2.5;
const SAMPLE_DURATION_MS = 2000;

type CalibrationState = {
  threshold: number;
  ambient: number | null;
  isCalibrated: boolean;
  isCalibrating: boolean;
  error: string | null;
};

type CalibrationContextValue = CalibrationState & {
  // Live RMS during calibration — written every audio callback (~24 Hz at
  // 48 kHz / 2048-sample buffer). The modal reads this in its own rAF loop
  // for the live mic preview without forcing a React re-render every frame.
  liveRmsRef: React.MutableRefObject<number>;
  calibrate: (deviceId?: string) => Promise<void>;
  reset: () => void;
};

const CalibrationContext = createContext<CalibrationContextValue | null>(null);

function percentile(arr: number[], p: number): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(Math.floor(sorted.length * p), sorted.length - 1);
  return sorted[idx];
}

export function CalibrationProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<CalibrationState>({
    threshold: DEFAULT_SPEECH_THRESHOLD,
    ambient: null,
    isCalibrated: false,
    isCalibrating: false,
    error: null,
  });

  const liveRmsRef = useRef(0);

  const calibrate = useCallback(async (deviceId?: string) => {
    setState((s) => ({ ...s, isCalibrating: true, error: null }));
    liveRmsRef.current = 0;

    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let processor: ScriptProcessorNode | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let silentGain: GainNode | null = null;

    try {
      // Same constraints the live session uses — calibration must measure
      // the post-processing signal that the VAD will actually see, not raw
      // mic floor without browser-side NS / EC / AGC. AGC is on (mirrors
      // the pipeline change) so the threshold is anchored to the level the
      // browser will normalise the user's voice to.
      const constraints: MediaTrackConstraints = {
        noiseSuppression: true,
        echoCancellation: true,
        autoGainControl: true,
        channelCount: 1,
      };
      if (deviceId) constraints.deviceId = { exact: deviceId };
      stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });

      ctx = new AudioContext({ latencyHint: "interactive" });
      try {
        await ctx.resume();
      } catch {
        // resume() may need a user gesture on some browsers; the click
        // that opened the modal counts, but iOS Safari can still reject.
        // The processor will still run as long as the context isn't suspended.
      }

      source = ctx.createMediaStreamSource(stream);
      processor = ctx.createScriptProcessor(2048, 1, 1);
      // Silent-gain destination keeps Chrome from suspending the
      // ScriptProcessor — same trick the live pipeline uses.
      silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);

      const samples: number[] = [];
      processor.onaudioprocess = (e) => {
        const input = e.inputBuffer.getChannelData(0);
        let sumSq = 0;
        for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
        const rms = Math.sqrt(sumSq / input.length);
        samples.push(rms);
        liveRmsRef.current = rms;
      };

      await new Promise<void>((res) => setTimeout(res, SAMPLE_DURATION_MS));

      // 95th percentile is more robust than max — ignores a single cough
      // or chair creak. With 2 s of 24 Hz callbacks we get ~48 samples;
      // p95 is the 46th sample, which captures the upper edge of normal
      // ambient noise but excludes the loudest 1-2 outliers.
      const ambient = percentile(samples, 0.95);
      const threshold = Math.max(FLOOR, Math.min(CEIL, ambient * SAFETY_MULT));

      // eslint-disable-next-line no-console
      console.log(
        `VAD calibrated — ambient(p95): ${ambient.toFixed(4)} → threshold: ${threshold.toFixed(4)} (samples: ${samples.length})`,
      );

      setState({
        threshold,
        ambient,
        isCalibrated: true,
        isCalibrating: false,
        error: null,
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("Calibration failed:", err);
      const isPermission = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
      const isNotFound = err instanceof DOMException && err.name === "NotFoundError";
      const msg = err instanceof Error ? err.message : String(err);
      setState((s) => ({
        ...s,
        isCalibrating: false,
        error: isPermission
          ? "Microphone access was denied. Allow microphone permission in your browser and try again."
          : isNotFound
          ? "No microphone found. Plug in a mic and try again."
          : `Calibration failed: ${msg}`,
      }));
    } finally {
      if (processor) {
        processor.onaudioprocess = null;
        try { processor.disconnect(); } catch { /* already disconnected */ }
      }
      if (source) {
        try { source.disconnect(); } catch { /* already disconnected */ }
      }
      if (silentGain) {
        try { silentGain.disconnect(); } catch { /* already disconnected */ }
      }
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (ctx) {
        try { await ctx.close(); } catch { /* already closed */ }
      }
      liveRmsRef.current = 0;
    }
  }, []);

  const reset = useCallback(() => {
    setState({
      threshold: DEFAULT_SPEECH_THRESHOLD,
      ambient: null,
      isCalibrated: false,
      isCalibrating: false,
      error: null,
    });
    liveRmsRef.current = 0;
  }, []);

  return (
    <CalibrationContext.Provider value={{ ...state, liveRmsRef, calibrate, reset }}>
      {children}
    </CalibrationContext.Provider>
  );
}

export function useCalibration(): CalibrationContextValue {
  const ctx = useContext(CalibrationContext);
  if (!ctx) {
    throw new Error("useCalibration must be used inside <CalibrationProvider>");
  }
  return ctx;
}

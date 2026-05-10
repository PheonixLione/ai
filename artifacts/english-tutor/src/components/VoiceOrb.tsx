// VoiceOrb — Replit-style port (2026-04-29) with frequency-driven AI bars.
//
// Architectural rule: TWO elements react to live audio — the inner orb's
// transform: scale(...) (during listening, driven by mic volume) and the
// AI-speaking wave bars (driven by REAL frequency data from aiAnalyserRef
// inside a screen-owned rAF loop, NOT a fake CSS keyframe). Concentric
// ping rings remain fixed-cadence CSS keyframes for visual heartbeat.
//
// The wave bars sample distinct frequency bins (per-bar) at 60 fps, write
// transform/opacity directly to the DOM (no React in the path), and idle
// gracefully via decay when state leaves ai-speaking. They are NEVER
// driven by a fixed-cadence keyframe — they MUST track Aria's actual voice.
//
// Why: previous version had 14 Framer Motion targets driven by props,
// costing 10–12 ms/frame on mid-range hardware. The earlier "fix" was a
// fake aria-wave CSS keyframe that just looped on a timer with no audio
// connection. Now the bars track real frequency bins and the cost stays
// near zero (one rAF tick per frame, single pass over 7 DOM nodes).
// See CLAUDE.md §21: VoiceOrb animation rule + AI-bars 60fps rule.
//
// **Do NOT** revert the bars to a CSS keyframe.
// **Do NOT** add Framer Motion to anything in this file.
// **Do NOT** route bar updates through React state — direct DOM only.

import { useEffect, useRef } from "react";

export type OrbState = "idle" | "connecting" | "ready" | "listening" | "ai-speaking" | "error";

type VoiceOrbProps = {
  state: OrbState;
  /** Mic volume normalised 0..1 — drives the inner orb scale during listening. */
  micVolume?: number;
  /** Aria voice level — accepted for API compatibility, currently unused
   *  (AI-speaking uses a fixed 1.15 scale per the Replit pattern). */
  aiVolume?: number;
  /** AI-side AnalyserNode (from useAudioPipeline). The wave-bar rAF loop
   *  reads `getByteFrequencyData` from this and writes per-bin scaleY to
   *  each bar. When undefined (e.g. component used in isolation), the bars
   *  stay at rest. */
  aiAnalyserRef?: React.MutableRefObject<AnalyserNode | null>;
  /** iOS Safari fallback. WebKit's AnalyserNode often returns all-zero
   *  frequency data on iPhone even while audio is playing, so the wave
   *  bars stay flat. This ref carries an RMS-derived level computed in a
   *  ScriptProcessor (plain JS, immune to the WebKit bug). When the FFT
   *  bins read zero, each bar derives its scaleY from this level plus a
   *  per-bar phase offset so the 7 bars still look independent rather
   *  than moving in lockstep. */
  aiAudioLevelRef?: React.MutableRefObject<number>;
  /** Bulletproof iOS path. Reads a precomputed RMS envelope of the AI
   *  audio chunks indexed by audioCtx.currentTime — the envelope is
   *  captured from raw decoded PCM BEFORE it touches Web Audio, so it's
   *  immune to every WebKit playback-tap bug we've hit (analyser silent,
   *  ScriptProcessor empty, etc.). Returns 0 on non-iOS where the
   *  envelope queue is never populated. Preferred over aiAudioLevelRef
   *  in the fallback when both are present. */
  getAiAudioLevel?: () => number;
  /** Diameter in pixels of the outer wrapper. Inner orb is ~55% of this. */
  size?: number;
  /** Low-end device mode: fewer bars, 30fps, no ping rings. */
  lowEnd?: boolean;
};

export function VoiceOrb({ state, micVolume = 0, aiAnalyserRef, aiAudioLevelRef, getAiAudioLevel, size = 220, lowEnd = false }: VoiceOrbProps) {
  const isListening = state === "listening";
  const isAi = state === "ai-speaking";
  const isError = state === "error";
  const isConnecting = state === "connecting";
  const isIdle = state === "idle" || state === "ready";
  const isActive = !isIdle;

  const innerSize = Math.round(size * 0.55);

  // Wave-bar refs. waveBarsRef is the container; we mutate its children's
  // style.transform / style.opacity directly. smoothedBins keeps a JS-side
  // exponential running average per bar (on top of the AnalyserNode's own
  // smoothingTimeConstant=0.85) — three smoothing layers total: AnalyserNode
  // → JS exponential → CSS 60ms transition. That's what produces the silky
  // "voice envelope" feel rather than a flicker.
  const waveBarsRef = useRef<HTMLDivElement>(null);
  const barCount = lowEnd ? 5 : 7;
  const smoothedBins = useRef<number[]>(new Array(barCount).fill(0));

  useEffect(() => {
    let rafId = 0;
    const BAR_COUNT = lowEnd ? 5 : 7;
    const BIN_INDICES = lowEnd ? [2, 4, 7, 10, 13] : [2, 4, 7, 10, 13, 15, 18];
    const SMOOTHING = 0.82;
    const PHASE_OFFSETS = lowEnd ? [0, 0.7, 1.3, 1.9, 0.5] : [0, 0.7, 1.3, 1.9, 0.5, 1.1, 1.7];

    const animate = () => {
      const container = waveBarsRef.current;
      const analyser = aiAnalyserRef?.current;

      if (container && analyser && state === "ai-speaking") {
        const bufferLength = analyser.frequencyBinCount;
        const data = new Uint8Array(bufferLength);
        analyser.getByteFrequencyData(data);

        // Detect WebKit's "AnalyserNode returns all zeros" bug. If we're
        // mid-utterance but every byte is 0, fall back to a precomputed
        // RMS source. Prefer the envelope (getAiAudioLevel) — captured
        // from raw PCM before it touches Web Audio, so it's the most
        // reliable signal on iOS — and fall back to the ScriptProcessor
        // probe ref only if the envelope reader isn't wired up. PC
        // browsers never trigger this branch because their FFT is
        // populated, so the probe/envelope values are irrelevant there.
        let fftSum = 0;
        for (let i = 0; i < data.length; i++) fftSum += data[i];
        const envelopeLevel = getAiAudioLevel ? getAiAudioLevel() : 0;
        const probeLevel = aiAudioLevelRef?.current ?? 0;
        const fallbackLevel = envelopeLevel > 0 ? envelopeLevel : probeLevel;
        const useFallback = fftSum === 0 && fallbackLevel > 0;
        const t = useFallback ? performance.now() / 1000 : 0;

        const bars = container.children;
        for (let i = 0; i < Math.min(BAR_COUNT, bars.length); i++) {
          let raw: number;
          if (useFallback) {
            // RMS times a slow per-bar oscillator, so each bar's amplitude
            // breathes independently around the overall level. ~5 Hz base
            // rate * irrational phase offset → no two bars ever line up.
            const phase = t * 5 + PHASE_OFFSETS[i];
            const variant = (Math.sin(phase) + 1) / 2; // 0..1
            raw = fallbackLevel * (0.5 + 0.5 * variant);
          } else {
            raw = (data[BIN_INDICES[i]] || 0) / 255;
          }
          smoothedBins.current[i] = smoothedBins.current[i] * SMOOTHING + raw * (1 - SMOOTHING);
          const val = smoothedBins.current[i];
          const bar = bars[i] as HTMLElement;
          // scaleY 0.15 (silent) → 1.0 (loud). Opacity tracks alongside so
          // quiet bars fade rather than visibly resting at a hard floor.
          const scaleY = 0.15 + val * 0.85;
          bar.style.transform = `scaleY(${scaleY})`;
          bar.style.opacity = `${0.5 + val * 0.5}`;
        }
      } else if (container) {
        // Not ai-speaking — decay the smoothed values so bars glide back
        // to rest instead of snapping. Once everything is below 0.01 we
        // stop the rAF loop entirely until the next ai-speaking turn.
        const bars = container.children;
        let anyMoving = false;
        for (let i = 0; i < Math.min(BAR_COUNT, bars.length); i++) {
          smoothedBins.current[i] *= 0.9;
          if (smoothedBins.current[i] < 0.01) smoothedBins.current[i] = 0;
          else anyMoving = true;
          const bar = bars[i] as HTMLElement;
          const scaleY = 0.15 + smoothedBins.current[i] * 0.85;
          bar.style.transform = `scaleY(${scaleY})`;
          bar.style.opacity = `${0.5 + smoothedBins.current[i] * 0.5}`;
        }
        if (!anyMoving) return;
      }
      rafId = requestAnimationFrame(animate);
    };

    if (state === "ai-speaking" || smoothedBins.current.some((v) => v > 0.01)) {
      rafId = requestAnimationFrame(animate);
    }

    return () => cancelAnimationFrame(rafId);
  }, [state, aiAnalyserRef, aiAudioLevelRef, getAiAudioLevel, lowEnd]);

  // Replit pattern verbatim:
  //   listening    → 1 + micVolume * 0.35   (0..0.35 from real voice)
  //   ai-speaking  → 1.15                   (fixed; cosmetic, not voice-driven)
  //   anything else→ 1
  const pulseScale = isListening
    ? 1 + Math.min(micVolume, 1) * 0.35
    : isAi
    ? 1.15
    : 1;

  const orbBg = isError
    ? "linear-gradient(135deg, var(--color-error) 0%, #8E2A1F 100%)"
    : isAi
    ? "linear-gradient(135deg, var(--color-coral) 0%, var(--color-coral-strong) 60%, color-mix(in oklab, var(--color-spark) 35%, var(--color-coral)) 100%)"
    : isConnecting
    ? "linear-gradient(135deg, var(--color-amber) 0%, var(--color-coral) 100%)"
    : isListening
    ? "linear-gradient(135deg, var(--color-coral) 0%, var(--color-coral-strong) 100%)"
    : "linear-gradient(135deg, color-mix(in oklab, var(--color-coral) 70%, transparent) 0%, color-mix(in oklab, var(--color-coral-strong) 70%, transparent) 100%)";

  // Static glow per state. Transitions on state change only — never on every
  // volume tick. Recomputing box-shadow strings per render was a measurable
  // chunk of paint time before; this fixes it.
  const glow = isError
    ? "0 24px 48px color-mix(in oklab, var(--color-error) 40%, transparent)"
    : isAi
    ? "0 0 60px color-mix(in oklab, var(--color-spark) 60%, transparent), 0 24px 48px color-mix(in oklab, var(--color-coral) 40%, transparent)"
    : isListening
    ? "0 24px 56px color-mix(in oklab, var(--color-coral) 50%, transparent)"
    : "0 24px 48px color-mix(in oklab, var(--color-coral) 35%, transparent)";

  return (
    <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
      {/* Three concentric ping rings — fixed CSS cadence, staggered. Replit
          pattern: width grows linearly, animation duration grows linearly,
          delay grows linearly, base opacity decreases linearly. */}
      {isActive && !lowEnd && [0, 1, 2].map((i) => (
        <span
          key={i}
          className="absolute rounded-full border"
          style={{
            width: innerSize + i * 24,
            height: innerSize + i * 24,
            borderColor: isError
              ? "color-mix(in oklab, var(--color-error) 35%, transparent)"
              : "color-mix(in oklab, var(--color-coral) 35%, transparent)",
            animation: `aria-ping ${1.2 + i * 0.4}s cubic-bezier(0, 0, 0.2, 1) infinite`,
            animationDelay: `${i * 0.2}s`,
            opacity: 0.4 - i * 0.1,
            willChange: "transform",
          }}
          aria-hidden
        />
      ))}

      {/* Inner orb — the ONE volume-reactive element. */}
      <div
        className="relative flex items-center justify-center rounded-full"
        style={{
          width: innerSize,
          height: innerSize,
          background: orbBg,
          boxShadow: glow,
          transform: `scale(${pulseScale})`,
          transition: "transform 0.08s ease-out",
          willChange: "transform",
        }}
        role="status"
        aria-live="polite"
        aria-label={
          isListening ? "Listening" :
          isAi ? "Coach Aira is speaking" :
          isConnecting ? "Connecting" :
          isError ? "Session error" :
          "Idle"
        }
      >
        {/* Inner highlight for dimensionality. Pure CSS, no animation. */}
        <span
          className="absolute inset-0 rounded-full pointer-events-none"
          style={{
            background: "radial-gradient(circle at 30% 25%, rgba(255,255,255,0.35) 0%, transparent 40%)",
            mixBlendMode: "screen",
          }}
          aria-hidden
        />

        {isConnecting && (
          <span
            className="border-2 border-bone/80 border-t-transparent rounded-full animate-spin"
            style={{ width: Math.round(innerSize * 0.28), height: Math.round(innerSize * 0.28) }}
          />
        )}

        {isListening && (
          <svg className="text-bone" style={{ width: Math.round(innerSize * 0.4), height: Math.round(innerSize * 0.4) }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
          </svg>
        )}

        {isAi && (
          <div ref={waveBarsRef} className="flex items-end gap-[3px]" style={{ height: Math.round(innerSize * 0.36) }}>
            {Array.from({ length: barCount }, (_, i) => (
              <span
                key={i}
                className="rounded-full bg-white/90"
                style={{
                  width: 4,
                  height: "100%",
                  transformOrigin: "bottom",
                  transform: "scaleY(0.15)",
                }}
              />
            ))}
          </div>
        )}

        {isError && (
          <svg className="text-bone" style={{ width: Math.round(innerSize * 0.4), height: Math.round(innerSize * 0.4) }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
          </svg>
        )}

        {isIdle && (
          <svg className="text-bone/85" style={{ width: Math.round(innerSize * 0.4), height: Math.round(innerSize * 0.4) }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.4}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
          </svg>
        )}
      </div>
    </div>
  );
}

import { motion } from "motion/react";

export type OrbState = "idle" | "connecting" | "ready" | "listening" | "ai-speaking" | "error";

type VoiceOrbProps = {
  state: OrbState;
  /** Mic volume normalised 0..1 — used to scale the orb when listening. */
  micVolume?: number;
  /** Diameter in pixels of the inner orb. Outer rings scale around it. */
  size?: number;
};

export function VoiceOrb({ state, micVolume = 0, size = 200 }: VoiceOrbProps) {
  const isListening = state === "listening";
  const isAi = state === "ai-speaking";
  const isError = state === "error";
  const isIdle = state === "idle" || state === "ready";
  const isConnecting = state === "connecting";

  // Scale rule: listening responds to mic; AI speaking has its own slow pulse;
  // idle breathes via CSS; everything else stays at 1.
  const scale = isListening ? 1 + Math.min(micVolume, 1) * 0.28 : 1;

  // The visual gradient. Coral primary; spark accent kicks in only when AI speaks.
  const orbBg = isError
    ? "linear-gradient(160deg, var(--color-error) 0%, #8E2A1F 100%)"
    : isAi
    ? "linear-gradient(160deg, var(--color-coral) 0%, var(--color-coral-strong) 60%, color-mix(in oklab, var(--color-spark) 35%, var(--color-coral)) 100%)"
    : "linear-gradient(160deg, var(--color-coral) 0%, var(--color-coral-strong) 100%)";

  // Soft ambient glow behind the orb for atmosphere.
  const glow = isAi
    ? "0 0 60px color-mix(in oklab, var(--color-spark) 60%, transparent), 0 24px 48px color-mix(in oklab, var(--color-coral) 40%, transparent)"
    : isError
    ? "0 24px 48px color-mix(in oklab, var(--color-error) 40%, transparent)"
    : "0 24px 48px color-mix(in oklab, var(--color-coral) 35%, transparent)";

  const innerSize = Math.round(size * 0.6);

  return (
    <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
      {/* Listening rings */}
      {isListening && [0, 1, 2].map((i) => (
        <span
          key={i}
          className="absolute rounded-full border border-coral/40"
          style={{
            width: innerSize + i * 20,
            height: innerSize + i * 20,
            animation: `aria-ring-pulse ${1.4 + i * 0.35}s cubic-bezier(0,0,0.2,1) infinite`,
            animationDelay: `${i * 0.18}s`,
          }}
        />
      ))}

      {/* AI-speaking single soft halo */}
      {isAi && (
        <motion.span
          className="absolute rounded-full"
          style={{
            width: innerSize + 32,
            height: innerSize + 32,
            background: "radial-gradient(circle, color-mix(in oklab, var(--color-spark) 30%, transparent) 0%, transparent 70%)",
          }}
          animate={{ scale: [1, 1.08, 1], opacity: [0.6, 1, 0.6] }}
          transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}
        />
      )}

      {/* Connecting: slow, friendly pulse — signals "loading, not broken" */}
      {isConnecting && (
        <motion.span
          className="absolute rounded-full"
          style={{
            width: innerSize + 28,
            height: innerSize + 28,
            background: "radial-gradient(circle, color-mix(in oklab, var(--color-coral) 28%, transparent) 0%, transparent 70%)",
          }}
          animate={{ scale: [1, 1.06, 1], opacity: [0.35, 0.75, 0.35] }}
          transition={{ duration: 2.4, repeat: Infinity, ease: "easeInOut" }}
        />
      )}

      <motion.div
        animate={{ scale }}
        transition={{ type: "tween", ease: "easeOut", duration: 0.08 }}
        className={`relative flex items-center justify-center rounded-full ${isIdle || isConnecting ? "animate-breathe" : ""}`}
        style={{
          width: innerSize,
          height: innerSize,
          background: orbBg,
          boxShadow: glow,
        }}
        role="status"
        aria-live="polite"
        aria-label={
          isListening ? "Listening" :
          isAi ? "Coach Aria is speaking" :
          isConnecting ? "Connecting" :
          isError ? "Session error" :
          "Idle"
        }
      >
        {/* Inner highlight to give the orb dimension. */}
        <span
          className="absolute inset-0 rounded-full pointer-events-none"
          style={{
            background: "radial-gradient(circle at 30% 25%, rgba(255,255,255,0.35) 0%, transparent 40%)",
            mixBlendMode: "screen",
          }}
          aria-hidden
        />

        {/* State-specific glyph */}
        {isConnecting && (
          <span className="w-7 h-7 border-2 border-bone/80 border-t-transparent rounded-full animate-spin" />
        )}
        {isListening && (
          <svg className="w-1/3 h-1/3 text-bone" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
          </svg>
        )}
        {isAi && (
          <div className="flex items-end gap-1.5 h-1/3">
            {[0, 1, 2, 3, 4].map((i) => (
              <span
                key={i}
                className="w-[3px] rounded-full bg-bone"
                style={{
                  animation: "aria-bar-wave 0.95s ease-in-out infinite",
                  animationDelay: `${i * 0.09}s`,
                  height: "100%",
                }}
              />
            ))}
          </div>
        )}
        {isError && (
          <svg className="w-1/3 h-1/3 text-bone" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
          </svg>
        )}
        {isIdle && (
          <svg className="w-1/3 h-1/3 text-bone/85" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.4}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
          </svg>
        )}
      </motion.div>
    </div>
  );
}

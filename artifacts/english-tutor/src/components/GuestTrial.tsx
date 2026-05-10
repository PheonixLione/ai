import { motion } from "motion/react";
import { LogoIcon } from "./LogoIcon";
import { ThemeToggle } from "./ui/ThemeToggle";
import { Button } from "./ui/Button";

export function GuestTrial({
  onTryVoice,
  onSwitchToAuth,
}: {
  onTryVoice: () => void;
  onSwitchToAuth: () => void;
}) {
  return (
    <div className="min-h-[100svh] bg-bone text-coffee relative overflow-hidden flex flex-col">
      <div className="absolute top-4 right-4 z-20">
        <ThemeToggle />
      </div>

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
          <header className="text-center mb-10">
            <div className="flex justify-center mb-4">
              <LogoIcon size={64} withBackground />
            </div>
            <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-stone mb-3">
              Coach Aira
            </p>
            <h1 className="font-display text-[2.25rem] sm:text-[2.75rem] leading-[0.95] text-coffee">
              Practice speaking English
            </h1>
            <p className="mt-3 text-stone text-sm sm:text-base leading-relaxed max-w-sm mx-auto">
              Have a real voice conversation with Aira. She listens, responds, and never judges.
            </p>
          </header>

          <div className="flex flex-col gap-3 max-w-xs mx-auto">
            <Button size="lg" fullWidth onClick={onTryVoice}>
              Try Aira — no sign-up needed
            </Button>
            <p className="text-center text-[11px] text-stone/70">
              Uses your microphone · Currently free · 2-minute preview
            </p>
          </div>

          <div className="text-center mt-8">
            <p className="text-stone text-sm">
              Already have an account?{" "}
              <button
                onClick={onSwitchToAuth}
                className="text-coral hover:text-coral-strong font-semibold transition-colors underline-offset-4 hover:underline"
              >
                Log in
              </button>
            </p>
          </div>
        </motion.div>
      </div>
    </div>
  );
}

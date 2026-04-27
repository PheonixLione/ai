import { motion, AnimatePresence } from "motion/react";

const DAY_LABELS = ["M", "T", "W", "T", "F", "S", "S"];

const MILESTONES: Record<number, string> = {
  3: "3 days in a row — a habit is forming.",
  7: "7 days straight — you're on fire.",
  14: "14 days straight — incredible dedication.",
  30: "30 days straight — unstoppable.",
};

type StreakWidgetProps = {
  currentStreak: number;
  longestStreak: number;
  weekActivity: boolean[];
};

function FlameIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M13.5 0.67c0 0 .74 2.65.74 4.8 0 2.06-1.35 3.73-3.41 3.73-2.07 0-3.63-1.67-3.63-3.73l.03-.36C5.21 7.51 4 10.62 4 14a8 8 0 0 0 16 0c0-4.16-2-7.86-6.5-13.33zM11.71 19c-1.78 0-3.22-1.4-3.22-3.14 0-1.62 1.05-2.76 2.81-3.12 1.77-.36 3.6-1.21 4.62-2.58.39 1.29.59 2.65.59 4.04 0 2.65-2.15 4.8-4.8 4.8z" />
    </svg>
  );
}

function TrophyIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden>
      <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 18.75h-9m9 0a3 3 0 013 3h-15a3 3 0 013-3m9 0v-3.375c0-.621-.503-1.125-1.125-1.125h-.871M7.5 18.75v-3.375c0-.621.504-1.125 1.125-1.125h.872m5.007 0H9.497m5.007 0a7.454 7.454 0 01-.982-3.172M9.497 14.25a7.454 7.454 0 00.981-3.172M5.25 4.236c-.982.143-1.954.317-2.916.52A6.003 6.003 0 007.73 9.728M5.25 4.236V4.5c0 2.108.966 3.99 2.48 5.228M5.25 4.236V2.721C7.456 2.41 9.71 2.25 12 2.25c2.291 0 4.545.16 6.75.47v1.516M7.73 9.728a6.726 6.726 0 002.748 1.35m8.272-6.842V4.5c0 2.108-.966 3.99-2.48 5.228m2.48-5.492a46.32 46.32 0 012.916.52 6.003 6.003 0 01-5.395 4.972m0 0a6.726 6.726 0 01-2.749 1.35m0 0a6.772 6.772 0 01-3.044 0" />
    </svg>
  );
}

export function StreakWidget({ currentStreak, longestStreak, weekActivity }: StreakWidgetProps) {
  return (
    <div className="w-full max-w-md bg-cream border border-line rounded-[var(--radius-lg)] px-6 py-6 flex flex-col gap-6 shadow-lg shadow-coral/5">
      {/* Streak number with flame icon */}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <span className="shrink-0 w-14 h-14 rounded-full bg-coral/15 flex items-center justify-center text-coral">
            <FlameIcon className="w-7 h-7" />
          </span>
          <div>
            <div className="flex items-baseline gap-1.5">
              <span className="font-display-soft text-[3.5rem] leading-none text-coffee tabular-nums">
                {currentStreak}
              </span>
              <span className="font-display text-stone text-base">
                {currentStreak === 1 ? "day" : "days"}
              </span>
            </div>
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-muted mt-1">In a row</p>
          </div>
        </div>
        {longestStreak > 0 && (
          <div className="text-right shrink-0">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-spark/30 border border-spark/60">
              <TrophyIcon className="w-3.5 h-3.5 text-coffee" />
              <span className="font-mono-tabular text-coffee text-xs font-bold">{longestStreak}</span>
            </span>
            <p className="font-mono text-[9px] uppercase tracking-[0.22em] text-muted mt-1.5">Best</p>
          </div>
        )}
      </div>

      {/* Day dots — coral active, line color inactive */}
      <div>
        <div className="flex items-center justify-between gap-1.5 sm:gap-2">
          {DAY_LABELS.map((label, i) => {
            const done = weekActivity[i];
            return (
              <div key={i} className="flex flex-col items-center gap-2 flex-1">
                <span
                  className={`w-3.5 h-3.5 rounded-full transition-all duration-300 ${
                    done ? "bg-coral shadow-sm shadow-coral/40" : "bg-line"
                  }`}
                  aria-hidden
                />
                <span className="font-mono text-[10px] text-muted uppercase tracking-wider">{label}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function MilestoneToast({ streak, onDismiss }: { streak: number; onDismiss: () => void }) {
  const message = MILESTONES[streak];
  return (
    <AnimatePresence>
      {message && (
        <motion.div
          initial={{ y: -20, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -20, opacity: 0 }}
          transition={{ type: "spring", stiffness: 350, damping: 28 }}
          className="fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.5rem)] max-w-sm"
        >
          <div className="flex items-center gap-3 px-4 py-3 rounded-[var(--radius-md)] bg-cream border border-spark/60 shadow-xl shadow-spark/20">
            <span className="shrink-0 w-9 h-9 rounded-full bg-coral/15 flex items-center justify-center text-coral">
              <FlameIcon className="w-5 h-5" />
            </span>
            <p className="font-voice text-coffee text-base leading-snug flex-1">
              {message}
            </p>
            <button
              onClick={onDismiss}
              className="text-stone hover:text-coffee transition-colors shrink-0"
              aria-label="Dismiss"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export { MILESTONES };

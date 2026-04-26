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

export function StreakWidget({ currentStreak, longestStreak, weekActivity }: StreakWidgetProps) {
  return (
    <div className="w-full max-w-sm bg-cream border border-line rounded-[var(--radius-lg)] px-5 py-4 flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex items-baseline gap-2">
          <span className="font-display-soft font-light text-[2.5rem] leading-none text-coral tabular-nums">
            {currentStreak}
          </span>
          <span className="text-stone text-xs font-sans">
            {currentStreak === 1 ? "day in a row" : "days in a row"}
          </span>
        </div>
        {longestStreak > 0 && (
          <div className="text-right">
            <p className="font-mono text-[10px] uppercase tracking-widest text-stone leading-none">Best</p>
            <p className="font-mono-tabular text-coffee text-sm font-semibold leading-none mt-1">{longestStreak}</p>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 pt-1">
        {DAY_LABELS.map((label, i) => (
          <div key={i} className="flex flex-col items-center gap-1.5 flex-1">
            <div
              className={`w-6 h-6 rounded-full transition-all duration-300 ${
                weekActivity[i]
                  ? "bg-coral shadow-sm shadow-coral/40"
                  : "bg-transparent border-2 border-line"
              }`}
            />
            <span className="font-mono text-[10px] text-stone">{label}</span>
          </div>
        ))}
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
          <div className="flex items-center gap-3 px-4 py-3 rounded-[var(--radius-md)] bg-cream border border-spark/60 shadow-lg shadow-spark/20">
            <span className="shrink-0 w-8 h-8 rounded-full bg-spark/40 flex items-center justify-center font-mono text-coffee text-xs font-bold">
              {streak}
            </span>
            <p className="font-display italic text-coffee text-sm leading-snug flex-1" style={{ fontVariationSettings: '"opsz" 144' }}>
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

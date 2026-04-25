const DAY_LABELS = ["M", "T", "W", "T", "F", "S", "S"];

const MILESTONES: Record<number, string> = {
  3: "3 days in a row — great habit is forming! 🔥",
  7: "7 days in a row — you're on fire! 🔥",
  14: "14 days in a row — incredible dedication! 🔥",
  30: "30 days in a row — you're unstoppable! 🔥",
};

type StreakWidgetProps = {
  currentStreak: number;
  longestStreak: number;
  weekActivity: boolean[];
};

export function StreakWidget({ currentStreak, longestStreak, weekActivity }: StreakWidgetProps) {
  return (
    <div className="w-full max-w-sm bg-white/5 border border-white/10 rounded-2xl px-5 py-4 flex flex-col items-center gap-3 backdrop-blur-sm">
      <div className="flex items-center gap-3">
        <span className="text-4xl leading-none select-none">🔥</span>
        <div className="text-left">
          <p className="text-3xl font-bold text-white leading-none">{currentStreak}</p>
          <p className="text-indigo-300/80 text-xs font-medium mt-0.5">
            {currentStreak === 1 ? "day in a row!" : "days in a row!"}
          </p>
        </div>
        {longestStreak > 0 && (
          <div className="ml-auto text-right">
            <p className="text-white/40 text-xs font-medium leading-none">Best</p>
            <p className="text-white/60 text-sm font-bold leading-none mt-0.5">{longestStreak}</p>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        {DAY_LABELS.map((label, i) => (
          <div key={i} className="flex flex-col items-center gap-1">
            <div
              className={`w-6 h-6 rounded-full border-2 transition-all duration-300 ${
                weekActivity[i]
                  ? "bg-emerald-500 border-emerald-400 shadow-sm shadow-emerald-500/40"
                  : "bg-transparent border-white/20"
              }`}
            />
            <span className="text-[10px] text-white/30 font-medium">{label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function MilestoneToast({ streak, onDismiss }: { streak: number; onDismiss: () => void }) {
  const message = MILESTONES[streak];
  if (!message) return null;

  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 animate-fade-slide-in">
      <div className="flex items-center gap-3 px-5 py-3 rounded-2xl bg-gradient-to-r from-amber-500/90 to-orange-500/90 border border-amber-400/50 shadow-2xl shadow-amber-900/40 backdrop-blur-sm max-w-xs">
        <span className="text-2xl leading-none">🏆</span>
        <p className="text-white font-semibold text-sm leading-snug flex-1">{message}</p>
        <button
          onClick={onDismiss}
          className="text-white/70 hover:text-white transition-colors shrink-0"
          aria-label="Dismiss"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
}

export { MILESTONES };

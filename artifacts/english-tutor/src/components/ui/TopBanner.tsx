import { AnimatePresence, motion } from "motion/react";

export type BannerTone = "info" | "warning" | "error";

const toneClasses: Record<BannerTone, string> = {
  info: "bg-cream border-coral/40 text-coffee",
  warning: "bg-amber/15 border-amber/50 text-coffee",
  error: "bg-error/10 border-error/40 text-coffee",
};

const toneIcon: Record<BannerTone, string> = {
  info: "•",
  warning: "⏱",
  error: "!",
};

const toneAccent: Record<BannerTone, string> = {
  info: "bg-coral text-bone",
  warning: "bg-amber text-coffee",
  error: "bg-error text-bone",
};

export function TopBanner({
  message,
  tone = "info",
  onDismiss,
}: {
  message: string | null;
  tone?: BannerTone;
  onDismiss: () => void;
}) {
  return (
    <AnimatePresence>
      {message && (
        <motion.div
          initial={{ y: -16, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -16, opacity: 0 }}
          transition={{ duration: 0.22, ease: "easeOut" }}
          className="fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.5rem)] max-w-md"
        >
          <div
            role="alert"
            className={`flex items-center gap-3 px-4 py-3 rounded-[var(--radius-md)] border shadow-lg backdrop-blur-sm ${toneClasses[tone]}`}
          >
            <span
              className={`shrink-0 w-7 h-7 rounded-full flex items-center justify-center font-mono text-xs font-bold ${toneAccent[tone]}`}
              aria-hidden
            >
              {toneIcon[tone]}
            </span>
            <p className="font-sans text-sm leading-snug flex-1">{message}</p>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss"
              className="text-stone hover:text-coffee transition-colors shrink-0"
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

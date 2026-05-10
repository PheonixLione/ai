import { motion, AnimatePresence } from "motion/react";

// Shown when the loaded JS bundle is older than what nginx is currently
// serving (build-id mismatch detected by App.tsx). The Refresh button is the
// only action — we deliberately don't allow dismiss, because the whole point
// is to nudge the user onto the new build before their next session.
export function UpdateAvailableBanner({ visible }: { visible: boolean }) {
  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ y: -16, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -16, opacity: 0 }}
          transition={{ duration: 0.22, ease: "easeOut" }}
          className="fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.5rem)] max-w-md"
        >
          <div
            role="status"
            className="flex items-center gap-3 px-4 py-3 rounded-[var(--radius-md)] border border-coral/40 bg-cream text-coffee shadow-lg backdrop-blur-sm"
          >
            <span
              className="shrink-0 w-7 h-7 rounded-full flex items-center justify-center font-mono text-xs font-bold bg-coral text-bone"
              aria-hidden
            >
              ↻
            </span>
            <p className="font-sans text-sm leading-snug flex-1">
              A new version is available.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="shrink-0 px-3 py-1 rounded-[var(--radius-sm)] bg-coral text-bone font-sans text-sm font-medium hover:opacity-90 transition-opacity min-h-[36px]"
            >
              Refresh
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

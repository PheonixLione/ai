import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Button } from "./Button";
import { IS_MOBILE } from "../../lib/is-ios";

// Per-tab-session dismiss flag for mobile. sessionStorage is cleared when
// the tab/app is closed and survives in-app navigation, so on phones the
// modal fires once on hard refresh / first entry into the tab and stays
// quiet as the user taps between Home and Progress. PC ignores this key.
const SESSION_DISMISS_KEY = "aria_capacity_notice_session_v1";

// Launch-capacity heads-up.
//
// PC behaviour: shown EVERY time the host screen mounts (refresh OR
// in-app navigation back into Home/Progress). User asked for this
// explicitly — visibility is the goal on desktop where it doesn't feel
// like a refresh.
//
// Mobile behaviour: shown ONCE per tab session. Phones unmount and
// remount screens on every BottomNav tap, so re-firing the modal there
// felt like the page kept refreshing. sessionStorage scopes the dismiss
// to the current tab — hard-refresh or close+reopen tab still triggers
// it again, which is what mobile users expect when they pull-to-refresh.
//
// Mount points: home (CoachingScreen idle) and Progress (DashboardScreen).
// Explicitly NOT mounted on AssessmentScreen or during an active session,
// because interrupting a live or assessment session with a launch notice
// would be jarring and irrelevant — they're already past the entry point.
//
// Why this exists: Cloud Run runs aria-api at containerConcurrency=1 with
// maxScale=10, gating the platform at 10 simultaneous voice sessions. New
// users who try to start while every slot is busy will see their session
// never connect. This notice tells them up front that refreshing after a
// moment is the expected fix.
export function CapacityNoticeModal() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    // Mobile-only: skip if user already dismissed this tab session.
    if (IS_MOBILE) {
      try {
        if (sessionStorage.getItem(SESSION_DISMISS_KEY) === "1") return;
      } catch {
        // Private browsing / storage disabled — fall through and show
        // it; harmless to repeat in that edge case.
      }
    }
    // Brief delay so the host screen paints first; otherwise the modal
    // ambushes the user before they see what they navigated to.
    const t = window.setTimeout(() => setOpen(true), 400);
    return () => window.clearTimeout(t);
  }, []);

  const dismiss = () => {
    if (IS_MOBILE) {
      try {
        sessionStorage.setItem(SESSION_DISMISS_KEY, "1");
      } catch {
        /* see comment above */
      }
    }
    setOpen(false);
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[60] flex items-center justify-center px-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          aria-modal="true"
          role="dialog"
        >
          <motion.div
            className="absolute inset-0 bg-coffee/55 backdrop-blur-sm"
            onClick={dismiss}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          />
          <motion.div
            className="relative w-full max-w-md bg-cream border border-line rounded-[var(--radius-lg)] shadow-2xl shadow-coffee/20 px-6 py-7 space-y-4"
            initial={{ opacity: 0, y: 16, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 280, damping: 26 }}
          >
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-coral">
                Heads up
              </span>
              <span className="px-2 py-0.5 rounded-full bg-spark/30 border border-spark/60 text-[10px] font-mono uppercase tracking-wider text-coffee">
                Early launch
              </span>
            </div>

            <h2 className="font-display text-coffee text-2xl leading-tight">
              Aira is just getting started
            </h2>

            <div className="space-y-3 text-coffee/90 text-sm leading-relaxed font-sans">
              <p>
                Right now the platform can host up to <strong className="text-coffee">10 people</strong>{" "}
                speaking with Aira at the same time. If you try to start a session and nothing
                connects, all the slots are full at that moment.
              </p>
              <p>
                Please be patient — just wait a minute and{" "}
                <strong className="text-coffee">refresh the page</strong> to try again. A slot
                usually opens up quickly. Thanks for bearing with us while we scale up!
              </p>
            </div>

            <div className="flex justify-end pt-1">
              <Button onClick={dismiss} size="md">
                Got it
              </Button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

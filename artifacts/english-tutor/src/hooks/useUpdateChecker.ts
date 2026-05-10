import { useEffect, useRef, useState } from "react";
import { BUILD_ID } from "../lib/api";

// Detect new deployments while a tab stays open. Three triggers:
//   1. 60s interval (cheap 36-byte GET; doesn't drain battery)
//   2. Tab focus / visibilitychange (instant when user returns from another tab)
//   3. Imperative call via the returned probe (e.g., on Start-Training click)
// The banner is gated by the consumer (sessionState), so it only ever surfaces
// while the user is idle — never interrupts an active conversation.
// Once a mismatch is observed we stop polling — the banner persists until refresh.
export function useUpdateChecker(): { updateAvailable: boolean; checkVersionRef: React.MutableRefObject<() => void> } {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  // Held in a ref so other code paths (session-start, screen transitions, etc.)
  // can trigger an immediate version probe without waiting for the next tick.
  const checkVersionRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (BUILD_ID === "dev") return;
    let cancelled = false;
    let timer: number | undefined;

    const check = async () => {
      if (cancelled) return;
      try {
        const res = await fetch("/version.txt", { cache: "no-store" });
        if (!res.ok) return;
        const remote = (await res.text()).trim();
        if (cancelled) return;
        if (remote && remote !== BUILD_ID) {
          setUpdateAvailable(true);
          if (timer !== undefined) {
            window.clearInterval(timer);
            timer = undefined;
          }
        }
      } catch {
        // Network blip — try again next tick. Don't surface to the user.
      }
    };

    checkVersionRef.current = check;
    check();
    timer = window.setInterval(check, 60 * 1000);

    // iOS Safari and Android Chrome aggressively pause timers when the tab
    // is backgrounded. visibilitychange re-checks the moment the user returns.
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);
    // Fires when the tab regains keyboard focus — narrower than visibilitychange
    // but covers the desktop "click-back-into-the-tab" case on browsers where
    // visibilitychange isn't dispatched until the tab actually leaves the viewport.
    window.addEventListener("focus", check);

    return () => {
      cancelled = true;
      checkVersionRef.current = () => {};
      if (timer !== undefined) window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
    };
  }, []);

  return { updateAvailable, checkVersionRef };
}

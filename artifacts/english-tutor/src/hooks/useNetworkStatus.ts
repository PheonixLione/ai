import { useEffect, useRef, useState } from "react";

// Wait this long after the browser fires `offline` before declaring the
// connection genuinely down. Short blips (sub-second) on flaky Wi-Fi
// shouldn't end a session, but anything past ~5 s almost always means the
// link really is gone, not just a hiccup.
const HARD_OFFLINE_DELAY_MS = 4500;

type NavConnection = {
  effectiveType?: string;
  addEventListener?: (type: "change", cb: () => void) => void;
  removeEventListener?: (type: "change", cb: () => void) => void;
};

function getConnection(): NavConnection | undefined {
  return (navigator as unknown as { connection?: NavConnection }).connection;
}

function computeIsSlow(): boolean {
  const t = getConnection()?.effectiveType;
  return t === "slow-2g" || t === "2g";
}

export type UseNetworkStatusResult = {
  isSlow: boolean;
  // True from the moment the browser fires `offline`. Cleared on `online`.
  // Screens read this in their ws.onclose path to suppress the generic
  // "Lost connection" fallback so the hard-offline timer can own the
  // user-visible message.
  offlineRef: React.MutableRefObject<boolean>;
};

export function useNetworkStatus(opts: {
  active: boolean;
  onHardOffline: () => void;
}): UseNetworkStatusResult {
  const [isSlow, setIsSlow] = useState<boolean>(() => computeIsSlow());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const offlineRef = useRef(false);
  const cbRef = useRef(opts.onHardOffline);
  cbRef.current = opts.onHardOffline;

  useEffect(() => {
    if (!opts.active) {
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
      offlineRef.current = false;
      return;
    }
    const handleOffline = () => {
      offlineRef.current = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        cbRef.current();
      }, HARD_OFFLINE_DELAY_MS);
    };
    const handleOnline = () => {
      offlineRef.current = false;
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    };
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    if (!navigator.onLine) handleOffline();
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
      offlineRef.current = false;
    };
  }, [opts.active]);

  useEffect(() => {
    const c = getConnection();
    if (!c?.addEventListener) return;
    const handler = () => setIsSlow(computeIsSlow());
    c.addEventListener("change", handler);
    return () => c.removeEventListener?.("change", handler);
  }, []);

  return { isSlow, offlineRef };
}

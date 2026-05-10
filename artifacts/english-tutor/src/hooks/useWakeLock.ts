import { useEffect, useRef } from "react";

export function useWakeLock(active: boolean) {
  const lockRef = useRef<WakeLockSentinel | null>(null);

  useEffect(() => {
    if (!active || !("wakeLock" in navigator)) {
      lockRef.current?.release();
      lockRef.current = null;
      return;
    }

    let cancelled = false;

    navigator.wakeLock.request("screen").then((sentinel) => {
      if (cancelled) {
        sentinel.release();
        return;
      }
      lockRef.current = sentinel;
      sentinel.addEventListener("release", () => {
        if (lockRef.current === sentinel) lockRef.current = null;
      });
    }).catch(() => {});

    const reacquire = () => {
      if (!cancelled && document.visibilityState === "visible" && !lockRef.current) {
        navigator.wakeLock.request("screen").then((sentinel) => {
          if (cancelled) { sentinel.release(); return; }
          lockRef.current = sentinel;
        }).catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", reacquire);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", reacquire);
      lockRef.current?.release();
      lockRef.current = null;
    };
  }, [active]);
}

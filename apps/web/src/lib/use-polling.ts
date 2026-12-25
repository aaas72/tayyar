import { useEffect, useRef } from "react";

/**
 * Calls `load` every `intervalMs` while `enabled` is true and the tab is visible.
 * Skips ticks while `document.visibilityState === "hidden"` and triggers `load`
 * immediately when the tab becomes visible again.
 */
export function usePolling(load: () => unknown, intervalMs: number, enabled = true): void {
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    if (!enabled) return;

    const tick = () => {
      if (document.visibilityState === "hidden") return;
      void loadRef.current();
    };

    const timer = setInterval(tick, intervalMs);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [intervalMs, enabled]);
}

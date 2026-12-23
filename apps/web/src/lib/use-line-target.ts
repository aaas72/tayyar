"use client";

import { useEffect, useSyncExternalStore } from "react";

function subscribeHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener("popstate", onChange);
  };
}

/**
 * The line a `#L12` link points at (code search, blame's "previous" link).
 * Client navigation sets the hash with pushState, which CSS :target does not
 * see: the line is read from location.hash and scrolled to once it is drawn.
 */
export function useLineTarget(): number | null {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash, () => "");
  const target = /^#L\d+$/.test(hash) ? Number(hash.slice(2)) : null;
  useEffect(() => {
    if (target) document.getElementById(`L${target}`)?.scrollIntoView({ block: "center" });
  }, [target]);
  return target;
}

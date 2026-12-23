"use client";

import type { HealthReady } from "@tayyar/shared";
import { useEffect, useState } from "react";
import { useMessages, type Messages } from "@/i18n";

type State =
  | { kind: "loading" }
  | { kind: "ok"; database: string; uptime: number }
  | { kind: "error"; message: string };

/** Same-origin path; Next.js (dev) or Nginx (full profile) forwards it to the API. */
export const READY_URL = "/api/health/ready";

const uptimeText = (m: Messages["pages"]["health"], seconds: number) =>
  seconds < 3600 ? m.upMinutes(Math.max(1, Math.round(seconds / 60))) : seconds < 86_400 ? m.upHours(Math.round(seconds / 3600)) : m.upDays(Math.round(seconds / 86_400));

/** "System is running"; administrators also see the database state and uptime (ADR-055 §4). */
export function HealthStatus({ detail = false }: { detail?: boolean }) {
  const m = useMessages().pages.health;
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetch(READY_URL, { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as Partial<HealthReady>;
        if (!res.ok || body.status !== "ok") {
          setState({ kind: "error", message: `HTTP ${res.status} (database: ${body.database ?? "unknown"})` });
          return;
        }
        setState({ kind: "ok", database: body.database ?? "unknown", uptime: body.uptime ?? 0 });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setState({ kind: "error", message: err instanceof Error ? err.message : "API unreachable" });
      });
    return () => controller.abort();
  }, []);

  const dot =
    state.kind === "ok" ? "bg-success-emphasis" : state.kind === "error" ? "bg-danger-emphasis" : "bg-neutral-emphasis animate-pulse";

  return (
    <div className="flex items-center gap-3 rounded-md border border-line bg-subtle px-4 py-3" data-testid="health">
      <span className={`h-2.5 w-2.5 rounded-full ${dot}`} aria-hidden />
      <span className="text-sm">
        {state.kind === "loading" && m.checking}
        {state.kind === "ok" && (detail ? m.runningDetail(state.database === "up" ? m.databaseUp : state.database, uptimeText(m, state.uptime)) : m.running)}
        {state.kind === "error" && (detail ? m.unreachableDetail(state.message) : m.unreachable)}
      </span>
    </div>
  );
}

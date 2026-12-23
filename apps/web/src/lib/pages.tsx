import type { PagesBuildState } from "@tayyar/shared";
import type { ReactNode } from "react";
import { CheckCircleIcon, ClockIcon, IssueSkippedIcon, ProgressIcon, XCircleIcon } from "@/components/icons";
import { useMessages } from "@/i18n";
import { currentMessages } from "@/i18n/dictionaries";
import { ApiError, lookup, messageFor } from "./api";
import { repoApi } from "./repo";

/** Pages (Phase 15, ADR-066): API paths and messages. */
export const pagesApi = (fullName: string) => `${repoApi(fullName)}/pages`;
export const adminPagesApi = (fullName: string) => `/api/v1/admin/repos/${fullName}/pages`;

export function pagesMessage(error: unknown): string {
  return (error instanceof ApiError && lookup(currentMessages().errors.pages, error.code)) || messageFor(error);
}

type Look = { text: string; tone: string; icon: ReactNode };
const spin = "motion-safe:animate-spin";

/** A look whose text is read in the current language each time. */
const look = (state: PagesBuildState, tone: string, icon: ReactNode): Look => ({
  get text() {
    return currentMessages().ui.pagesState[state];
  },
  tone,
  icon,
});

/** How a build state looks: icon and text, never colour alone. */
export const PAGES_STATE: Record<PagesBuildState, Look> = {
  queued: look("queued", "text-attention", <ClockIcon />),
  running: look("running", "text-attention", <ProgressIcon className={spin} />),
  ready: look("ready", "text-success", <CheckCircleIcon />),
  failed: look("failed", "text-danger", <XCircleIcon />),
  expired: look("expired", "text-muted", <IssueSkippedIcon />),
};

export function PagesStateIcon({ state }: { state: PagesBuildState }) {
  const s = PAGES_STATE[state];
  const m = useMessages();
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 ${s.tone}`}>
      {s.icon}
      <span className="text-xs font-medium">{m.ui.pagesState[state]}</span>
    </span>
  );
}

export const pending = (state: PagesBuildState | null | undefined) => state === "queued" || state === "running";

/** 1.2 MB, 340 KB, 12 B */
export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}


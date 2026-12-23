import type { CiStateName, CommitStatusStateName } from "@tayyar/shared";
import type { ReactNode } from "react";
import { CheckCircleIcon, ClockIcon, IssueSkippedIcon, ProgressIcon, XCircleIcon, AlertIcon } from "@/components/icons";
import { useMessages } from "@/i18n";
import { currentMessages } from "@/i18n/dictionaries";
import { ApiError, lookup, messageFor } from "./api";
import { localizedRecord } from "./localized";
import { repoApi } from "./repo";

/** URLs of the CI pages and API (Phase 12, ADR-060). */
export const ciHref = (fullName: string) => `/${fullName}/ci`;
export const ciRunHref = (fullName: string, number: number) => `/${fullName}/ci/runs/${number}`;
export const ciApi = (fullName: string) => `${repoApi(fullName)}/ci`;

export function ciMessage(error: unknown): string {
  return (error instanceof ApiError && lookup(currentMessages().errors.ci, error.code)) || messageFor(error);
}

type Look = { text: string; tone: string; icon: (size: number) => ReactNode };
const spin = "motion-safe:animate-spin";

/** A look whose text is read in the current language each time. */
const look = (state: CiStateName, tone: string, icon: Look["icon"]): Look => ({
  get text() {
    return currentMessages().ui.ci.state[state];
  },
  tone,
  icon,
});

/** How each run, job and step state looks: always icon and text, never colour alone. */
export const CI_STATE: Record<CiStateName, Look> = {
  queued: look("queued", "text-attention", (s) => <ClockIcon size={s} />),
  running: look("running", "text-attention", (s) => <ProgressIcon size={s} className={spin} />),
  success: look("success", "text-success", (s) => <CheckCircleIcon size={s} />),
  failure: look("failure", "text-danger", (s) => <XCircleIcon size={s} />),
  error: look("error", "text-danger", (s) => <AlertIcon size={s} />),
  cancelled: look("cancelled", "text-muted", (s) => <IssueSkippedIcon size={s} />),
  skipped: look("skipped", "text-muted", (s) => <IssueSkippedIcon size={s} />),
};

/** A state icon with its name for screen readers (and as a tooltip). */
export function CiStateIcon({ state, size = 16 }: { state: CiStateName; size?: number }) {
  const s = CI_STATE[state];
  const text = useMessages().ui.ci.state[state];
  return (
    <span className={`inline-flex shrink-0 ${s.tone}`} title={text}>
      {s.icon(size)}
      <span className="sr-only">{text}</span>
    </span>
  );
}

const STATUS: Record<CommitStatusStateName, CiStateName> = { pending: "running", success: "success", failure: "failure", error: "error" };
export const STATUS_TEXT: Readonly<Record<CommitStatusStateName, string>> = localizedRecord((m) => m.ui.ci.status);

/** Commit status (combined or one context) as the same icons. */
export function StatusIcon({ state, size = 16, label }: { state: CommitStatusStateName; size?: number; label?: string }) {
  const s = CI_STATE[STATUS[state]];
  const words = useMessages().ui.ci.status;
  const text = label ?? words[state];
  return (
    <span className={`inline-flex shrink-0 ${s.tone}`} title={text}>
      {state === "pending" ? <ClockIcon size={size} /> : s.icon(size)}
      <span className="sr-only">{text}</span>
    </span>
  );
}

/** "2 dk 5 sn", "41 sn" (in the current language); null until it started. */
export function duration(startedAt: string | null, finishedAt: string | null, now = Date.now()): string | null {
  if (!startedAt) return null;
  const t = currentMessages().ui.ci;
  const seconds = Math.max(0, Math.round(((finishedAt ? Date.parse(finishedAt) : now) - Date.parse(startedAt)) / 1000));
  if (seconds < 60) return t.seconds(seconds);
  const m = Math.floor(seconds / 60);
  if (m < 60) return t.minutes(m, seconds % 60);
  return t.hours(Math.floor(m / 60), m % 60);
}

export const EVENT_TEXT: Readonly<Record<"push" | "pull_request" | "rerun", string>> = localizedRecord((m) => m.ui.ci.event);

// --- ANSI colours (§12): SGR codes become classes, never HTML or inline style ---

export type AnsiSegment = { text: string; className: string };
type Sgr = { fg: string | null; bold: boolean; dim: boolean; italic: boolean; underline: boolean };

const FG: Record<number, string> = {
  30: "text-muted",
  31: "text-danger",
  32: "text-success",
  33: "text-attention",
  34: "text-accent",
  35: "text-done",
  36: "text-accent",
  37: "text-fg",
  90: "text-muted",
  91: "text-danger",
  92: "text-success",
  93: "text-attention",
  94: "text-accent",
  95: "text-done",
  96: "text-accent",
  97: "text-fg",
};
const RESET: Sgr = { fg: null, bold: false, dim: false, italic: false, underline: false };

function apply(state: Sgr, params: string): Sgr {
  const codes = params === "" ? [0] : params.split(";").map((p) => (p === "" ? 0 : Number(p)));
  let s = { ...state };
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i]!;
    if (c === 0) s = { ...RESET };
    else if (c === 1) s.bold = true;
    else if (c === 2) s.dim = true;
    else if (c === 3) s.italic = true;
    else if (c === 4) s.underline = true;
    else if (c === 22) s = { ...s, bold: false, dim: false };
    else if (c === 23) s.italic = false;
    else if (c === 24) s.underline = false;
    else if (c === 39) s.fg = null;
    else if (FG[c]) s.fg = FG[c]!;
    else if (c === 38 || c === 48) i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0; // 256/true colour: skipped
  }
  return s;
}

const classOf = (s: Sgr) =>
  [s.fg, s.bold && "font-semibold", s.dim && "opacity-70", s.italic && "italic", s.underline && "underline"].filter(Boolean).join(" ");

/**
 * Splits log text into styled segments. Colour state carries across lines
 * (pass the state back in); other escape sequences (cursor moves, titles)
 * are dropped.
 */
const ESCAPE = /\x1b(?:\[([0-9;?]*)([A-Za-z])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
export function parseAnsi(text: string, start: Sgr = RESET): { segments: AnsiSegment[]; state: Sgr } {
  const segments: AnsiSegment[] = [];
  let state = start;
  let last = 0;
  const push = (t: string) => {
    if (!t) return;
    const className = classOf(state);
    const prev = segments.at(-1);
    if (prev && prev.className === className) prev.text += t;
    else segments.push({ text: t, className });
  };
  for (const m of text.matchAll(ESCAPE)) {
    push(text.slice(last, m.index));
    if (m[2] === "m") state = apply(state, m[1] ?? "");
    last = m.index + m[0].length;
  }
  push(text.slice(last));
  return { segments, state };
}
export const ANSI_RESET = RESET;
export type AnsiState = Sgr;

import { LOCALE_TAGS, type MaintenanceKind, type MaintenanceRun } from "@tayyar/shared";
import { currentLocale, currentMessages, type Messages } from "@/i18n/dictionaries";
import { localizedRecord } from "@/lib/localized";
import { formatBytes } from "@/lib/repo";

/** Plain-language view of maintenance runs (ADR-050): labels, one-line results, details. */
export const KIND_LABEL: Readonly<Record<MaintenanceKind, string>> = localizedRecord((m) => m.ui.maintenance.kind);

export type RunTone = "success" | "attention" | "danger" | "neutral";

type Summary = Record<string, unknown>;
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const count = (v: unknown): number => (v && typeof v === "object" && "count" in v ? num((v as { count: unknown }).count) : 0);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

const FINDING_KEYS = ["missingOnDisk", "strayDirectories", "prHeadRepair", "prHeadMissing", "releasesWithoutTag", "unfinishedPushes"] as const;
type FindingKey = (typeof FINDING_KEYS)[number];

/** Reconcile findings in a fixed order as [key, label]; the label is read in the current language. */
export const RECONCILE_FINDINGS: readonly (readonly [FindingKey, string])[] = FINDING_KEYS.map((key) => {
  const pair = [key, ""] as [FindingKey, string];
  Object.defineProperty(pair, 1, { enumerable: true, get: () => currentMessages().ui.maintenance.findings[key] });
  return pair;
});

export function reconcileDifferences(s: Summary): number {
  return RECONCILE_FINDINGS.reduce((n, [key]) => n + count(s[key]), 0);
}

/** Status word and tone of a run. A reconcile that found differences succeeded, but needs attention. */
export function runStatus(run: MaintenanceRun): { text: string; tone: RunTone } {
  const t = currentMessages().ui.maintenance.status;
  if (run.status === "RUNNING") return { text: t.running, tone: "neutral" };
  if (run.status === "FAILED") return { text: run.kind === "audit_verify" && !run.summary.error ? t.problemFound : t.failed, tone: "danger" };
  if (run.kind === "reconcile") {
    const diff = reconcileDifferences(run.summary);
    return diff === 0 ? { text: t.clean, tone: "success" } : { text: t.differences(diff), tone: "attention" };
  }
  if (run.kind === "audit_verify") return { text: t.intact, tone: "success" };
  if (run.kind === "repo_fsck") {
    if (num(run.summary.corrupt) > 0) return { text: t.corrupt(num(run.summary.corrupt)), tone: "danger" };
    return num(run.summary.errors) > 0 ? { text: t.incomplete, tone: "attention" } : { text: t.intact, tone: "success" };
  }
  if (run.kind === "repo_maintenance" && num(run.summary.failed) > 0) return { text: t.errorsIn(num(run.summary.failed)), tone: "attention" };
  return { text: t.succeeded, tone: "success" };
}

/**
 * Backup and restore run on the server's command line and record their error
 * in English (operators read it there). The page says the same in the
 * interface language; the technical detail stays available in brackets.
 */
const RUN_ERRORS: [RegExp, keyof Messages["ui"]["maintenance"]["runErrors"]][] = [
  [/^a write freeze is already in place/, "freezeInPlace"],
  [/^cannot create the write freeze/, "cannotFreeze"],
  [/^pg_dump failed/, "pgDump"],
  [/^pg_restore failed/, "pgRestore"],
  [/^cannot list refs of /, "listRefs"],
  [/^git bundle failed/, "bundle"],
  [/^git fsck failed/, "fsck"],
  [/^git bundle unbundle failed|^git update-ref failed|^bundle of .* refs/, "unbundle"],
  [/is in the manifest but not in the database dump/, "manifest"],
];

export function runErrorText(error: string): string {
  const known = RUN_ERRORS.find(([pattern]) => pattern.test(error));
  return known ? `${currentMessages().ui.maintenance.runErrors[known[1]]} (${error})` : error;
}

/** One line under the run: what it did (or why it failed). */
export function runSummaryLine(run: MaintenanceRun): string {
  const s = run.summary;
  const t = currentMessages().ui.maintenance.summary;
  if (run.status === "RUNNING") return t.pending;
  if (text(s.error)) return runErrorText(text(s.error));
  const join = (parts: string[]) => parts.filter(Boolean).join(" · ");
  switch (run.kind) {
    case "backup":
      return join([
        t.repos(num(s.repositories)),
        num(s.empty) ? t.empty(num(s.empty)) : "",
        list(s.missing).length ? t.missingOnDisk(list(s.missing).length) : "",
        formatBytes(num(s.bytes)),
        typeof s.freezeSeconds === "number" ? t.freeze(Math.round(s.freezeSeconds)) : "",
      ]);
    case "restore":
      return join([t.restored(num(s.restored)), num(s.empty) ? t.empty(num(s.empty)) : "", list(s.fsckFailures).length ? t.fsckFailures(list(s.fsckFailures).length) : ""]);
    case "reconcile": {
      const tag = LOCALE_TAGS[currentLocale()];
      const found = RECONCILE_FINDINGS.filter(([key]) => count(s[key]) > 0).map(([key, label]) => `${label.toLocaleLowerCase(tag)}: ${count(s[key])}`);
      return found.length ? found.join(" · ") : t.noDifferences(num(s.repositories));
    }
    case "repo_maintenance":
      return join([
        t.maintained(num(s.maintained)),
        t.skipped(num(s.skipped)),
        num(s.reclaimedKib) ? t.reclaimed(formatBytes(num(s.reclaimedKib) * 1024)) : "",
        num(s.failed) ? currentMessages().ui.maintenance.status.errorsIn(num(s.failed)) : "",
        s.stoppedForBackup === true ? t.stoppedForBackup : "",
        t.seconds(num(s.seconds)),
      ]);
    case "repo_fsck":
      return join([
        t.checkedOf(num(s.checked), num(s.repositories)),
        num(s.corrupt) ? t.corruptIn(num(s.corrupt)) : t.noCorruption,
        num(s.errors) ? t.uncheckable(num(s.errors)) : "",
        s.stoppedForBackup === true ? t.stoppedForBackup : "",
        t.seconds(num(s.seconds)),
      ]);
    case "audit_verify":
      return run.status === "FAILED"
        ? join([text(s.reason) || t.chainBroken, s.firstBadSeq ? t.firstBad(text(s.firstBadSeq)) : "", num(s.late) ? t.late(num(s.late)) : ""])
        : t.recordsChecked(num(s.checked).toLocaleString(LOCALE_TAGS[currentLocale()]));
  }
}

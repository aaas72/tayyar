import type { AdvisorySeverity, DismissReason, SecurityAlertState } from "@tayyar/shared";
import { currentMessages } from "@/i18n/dictionaries";
import { ApiError, lookup, messageFor } from "@/lib/api";
import { localizedRecord } from "@/lib/localized";
import { paramsOf, serverText } from "@/lib/server-text";

export const securityHref = (fullName: string) => `/${fullName}/security`;
export const securityApi = (fullName: string) => `/api/v1/repos/${fullName}/security/alerts`;

type Tone = "danger" | "attention" | "neutral" | "accent";
const severity = (key: AdvisorySeverity, tone: Tone) => ({
  get text() {
    return currentMessages().ui.security.severity[key];
  },
  tone,
});

/** Severity: always text with the colour (ADR-074 §6); the text is read in the current language. */
export const SEVERITY: Record<AdvisorySeverity, { readonly text: string; tone: Tone }> = {
  critical: severity("critical", "danger"),
  high: severity("high", "danger"),
  moderate: severity("moderate", "attention"),
  low: severity("low", "neutral"),
  unknown: severity("unknown", "neutral"),
};

export const STATE_TEXT: Readonly<Record<SecurityAlertState, string>> = localizedRecord((m) => m.ui.security.state);

/** ADR-074 §5. */
export const DISMISS_REASON_TEXT: Readonly<Record<DismissReason, string>> = localizedRecord((m) => m.ui.security.dismissReason);

export const MANIFEST_ERROR_TEXT: Readonly<Record<string, string>> = localizedRecord((m) => m.ui.security.manifestError);

/** The advisory page on osv.dev; ids are checked so a link never carries anything else. */
export const osvHref = (id: string) => (/^[A-Za-z0-9._-]{1,200}$/.test(id) ? `https://osv.dev/vulnerability/${encodeURIComponent(id)}` : null);

export function securityMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const detail = error.details.detail;
    // a code with its values (ADR-084); an older API sent the sentence itself
    if (error.code === "advisory_import_refused" && typeof detail === "string") return serverText(currentMessages(), detail, paramsOf(error.details, "params"));
    const own = lookup(currentMessages().errors.security, error.code);
    if (own) return own;
  }
  return messageFor(error);
}

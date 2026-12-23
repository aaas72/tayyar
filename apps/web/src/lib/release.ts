import { archiveUrl, type ArchiveFormat } from "@tayyar/shared";
import { currentMessages } from "@/i18n/dictionaries";
import { ApiError, lookup, messageFor } from "./api";

/** URLs of the tag and release pages (Phase 8, ADR-044). Release tags are SemVer, one path segment. */
export const tagsHref = (fullName: string) => `/${fullName}/tags`;
export const releasesHref = (fullName: string) => `/${fullName}/releases`;
export const releaseHref = (fullName: string, tag: string) => `/${fullName}/releases/tag/${encodeURIComponent(tag)}`;
export const newReleaseHref = (fullName: string, tag?: string) => `/${fullName}/releases/new${tag ? `?${new URLSearchParams({ tag })}` : ""}`;
export const editReleaseHref = (fullName: string, tag: string) => `/${fullName}/releases/edit/${encodeURIComponent(tag)}`;

/** Same-origin archive download (repository.read; the browser sends the session cookie). */
export function downloadHref(fullName: string, ref: string, format: ArchiveFormat): string {
  const [namespace = "", repo = ""] = fullName.split("/");
  return archiveUrl(namespace, repo, ref, format);
}

/**
 * Tag and release error codes; some share a code with branch screens but
 * mean the tag here (ref_conflict), so these take precedence.
 */
export function releaseMessage(error: unknown): string {
  return (error instanceof ApiError && lookup(currentMessages().errors.release, error.code)) || messageFor(error);
}

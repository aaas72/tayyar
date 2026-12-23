"use client";

import type { PagesPreviewResponse } from "@tayyar/shared";
import { useCallback, useEffect, useState } from "react";
import { GlobeIcon } from "@/components/icons";
import { Box } from "@/components/ui";
import { api } from "@/lib/api";
import { PagesStateIcon, pending } from "@/lib/pages";
import { pullApi } from "@/lib/pull";
import { paramsOf, serverText } from "@/lib/server-text";
import { useMessages } from "@/i18n";

const REFRESH_MS = 5000;

/**
 * ADR-066 §10: the pull request's Pages preview, above the checks and the
 * merge box. Nothing when the repository has no site with previews; the
 * preview is for repository readers only (the site asks for a login).
 */
export function PagesPreviewBox({ fullName, number, headSha }: { fullName: string; number: number; headSha: string }) {
  const [data, setData] = useState<PagesPreviewResponse | null>(null);
  const m = useMessages();
  const load = useCallback(() => {
    api<PagesPreviewResponse>(`${pullApi(fullName, number)}/pages-preview`).then(setData, () => setData(null));
  }, [fullName, number]);
  // a new head commit: a new preview
  useEffect(load, [load, headSha]);
  const preview = data?.preview ?? null;
  const waiting = pending(preview?.state) || (preview?.state === null && preview.source === "branch");
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);

  if (!preview) return null;
  return (
    <Box aria-label={m.review.preview.label}>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
        <GlobeIcon className="text-muted" />
        <span className="font-semibold">{m.review.preview.label}</span>
        {preview.state && <PagesStateIcon state={preview.state} />}
        <span className="font-mono text-xs text-muted">{preview.sha.slice(0, 7)}</span>
        <span className="flex-1" />
        {preview.state === "ready" && (
          <a href={preview.url} target="_blank" rel="noopener noreferrer" className="font-medium text-accent hover:underline">
            {m.review.preview.open}
          </a>
        )}
      </div>
      {preview.state !== "ready" && (
        <p className="border-t border-line-muted px-4 py-2 text-xs text-muted">
          {(preview.error && serverText(m, preview.error, paramsOf(preview, "errorParams"))) ??
            (preview.state === null
              ? preview.source === "ci"
                ? m.review.preview.noCiOutput
                : m.review.preview.preparing
              : preview.state === "expired"
                ? m.review.preview.expired
                : m.review.preview.preparing)}
        </p>
      )}
    </Box>
  );
}

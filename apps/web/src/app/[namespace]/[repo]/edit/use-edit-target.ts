"use client";

import { splitRefPath, type EditContext, type Refs, type Repository } from "@tayyar/shared";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useMessages } from "@/i18n";
import { api, messageFor } from "@/lib/api";
import { editContextApi } from "@/lib/edit";
import { decodeSegments } from "@/lib/repo";
import { useRepo } from "../use-repo";

/** Branch and path of /edit, /new and /upload; an empty repository has only its default branch. */
export function locateEdit(spec: string[] | string | undefined, repo: Repository, refs: Refs): { ref: string; path: string } | null {
  const segments = decodeSegments(spec);
  if (!segments || segments.length === 0) return null;
  if (refs.branches.length === 0 && refs.tags.length === 0) {
    return segments[0] === repo.defaultBranch ? { ref: repo.defaultBranch, path: segments.slice(1).join("/") } : null;
  }
  return splitRefPath(segments, { branches: new Set(refs.branches.map((b) => b.name)), tags: new Set(refs.tags.map((t) => t.name)) });
}

/** Repository, location and edit context of the current editing page. */
export function useEditTarget() {
  const m = useMessages();
  const { info, repo, refs, failure } = useRepo({ refs: true });
  const params = useParams<{ spec?: string[] }>();
  const location = repo && refs ? locateEdit(params.spec, repo, refs) : null;
  const ref = location?.ref ?? null;
  const path = location?.path ?? "";
  const [context, setContext] = useState<EditContext | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!repo || ref === null) return;
    api<EditContext>(editContextApi(repo.fullName, ref, path)).then(setContext, (err) => setError(messageFor(err)));
  }, [repo, ref, path]);

  const missing = repo && refs && !location ? m.code.repo.branchNotFound : null;
  return { info, repo, location, context, failure: failure ?? missing ?? error };
}

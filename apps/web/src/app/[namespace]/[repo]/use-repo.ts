"use client";

import type { Refs, Repository } from "@tayyar/shared";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { currentMessages } from "@/i18n";
import { ApiError, api, messageFor } from "@/lib/api";
import { repoApi } from "@/lib/repo";
import { useRequireSession } from "@/lib/session";

/** Repository (and optionally its refs) of the current /<ns>/<repo>/… page. */
export function useRepo(opts: { refs?: boolean } = {}) {
  const info = useRequireSession();
  const params = useParams<{ namespace: string; repo: string }>();
  const fullName = `${params.namespace}/${params.repo}`;
  const withRefs = opts.refs ?? false;
  const [repo, setRepo] = useState<Repository | null>(null);
  const [refs, setRefs] = useState<Refs | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const reload = useCallback(() => {
    Promise.all([api<Repository>(repoApi(fullName)), withRefs ? api<Refs>(`${repoApi(fullName)}/refs`) : Promise.resolve(null)]).then(
      ([r, f]) => {
        setRepo(r);
        setRefs(f);
      },
      (err) => setFailure(err instanceof ApiError && err.status === 404 ? currentMessages().code.repo.notFound : messageFor(err)),
    );
  }, [fullName, withRefs]);

  useEffect(() => {
    if (info) reload();
  }, [info, reload]);

  return { info, repo, refs, failure, reload, setRepo };
}

"use client";

import { REPO_PATHS, type RepositoryList } from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArchiveIcon, ProjectIcon, RepoIcon, SearchIcon } from "@/components/icons";
import { Alert, Box, EmptyState, Label, Pagination, RelativeTime, inputClass } from "@/components/ui";
import { TemplateLabel } from "@/components/template-label";
import { useMessages } from "@/i18n";
import { api, messageFor } from "@/lib/api";
import { repoHref } from "@/lib/repo";

/** Repositories the caller may read (the API filters), optionally of one namespace. */
export function RepoListCard({ title, namespace, actions }: { title: string; namespace?: string; actions?: ReactNode }) {
  const t = useMessages().ui.repoList;
  const [list, setList] = useState<RepositoryList | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (q: string, p: number) => {
      const params = new URLSearchParams({ page: String(p), ...(q ? { q } : {}), ...(namespace ? { namespace } : {}) });
      api<RepositoryList>(`${REPO_PATHS.repos}?${params}`).then(
        (res) => {
          setError(null);
          setList(res);
        },
        (err) => setError(messageFor(err)),
      );
    },
    [namespace],
  );

  // Filter as the user types (ADR-062): a short pause, then page 1 of the new query.
  useEffect(() => {
    const t = setTimeout(() => {
      setPage(1);
      load(query.trim(), 1);
    }, query ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, query]);

  const pages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;
  const go = (p: number) => {
    setPage(p);
    load(query.trim(), p);
  };

  return (
    <Box>
      <div className="flex flex-col gap-3 border-b border-line bg-subtle px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">
            {title}
            {list && <span className="ml-2 text-sm font-normal text-muted">{list.total}</span>}
          </h2>
          {actions}
        </div>
        <form
          className="flex gap-2"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            go(1);
          }}
        >
          <span className="relative flex flex-1 items-center">
            <SearchIcon className="pointer-events-none absolute left-2.5 text-muted" />
            <input aria-label={t.search} className={`${inputClass} pl-8`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.placeholder} />
          </span>
        </form>
      </div>
      {error && (
        <div className="p-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {list && list.items.length === 0 && <EmptyState icon={<RepoIcon size={24} />} title={t.empty} />}
      {list && list.items.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line text-xs text-muted">
              <tr>
                <th className="px-4 py-2.5 font-semibold">{t.repo}</th>
                <th className="px-4 py-2.5 font-semibold">{t.lastPush}</th>
                <th className="px-4 py-2.5 font-semibold">{t.created}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-muted">
              {list.items.map((r) => (
                <tr key={r.id} data-testid={`repo-${r.fullName}`}>
                  <td className="px-4 py-3">
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <Link href={repoHref(r.fullName)} className="text-base font-semibold text-accent hover:underline">
                          {r.fullName}
                        </Link>
                        {r.isArchived && (
                          <Label tone="attention" icon={<ArchiveIcon size={12} />}>
                            {t.archived}
                          </Label>
                        )}
                        <TemplateLabel scope={r.templateScope} />
                        {r.isEmpty && <Label>{t.isEmpty}</Label>}
                      </span>
                      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                        {r.namespaceKind === "USER" ? <RepoIcon size={12} /> : <ProjectIcon size={12} />}
                        <span className="shrink-0">{r.namespaceKind === "USER" ? t.personal : t.project}</span>
                        {r.description && <span className="truncate">· {r.description}</span>}
                      </span>
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">{r.pushedAt ? <RelativeTime value={r.pushedAt} /> : "—"}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">
                    <RelativeTime value={r.createdAt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list && pages > 1 && (
        <div className="border-t border-line px-4 py-2">
          <Pagination page={page} pages={pages} onPage={go} />
        </div>
      )}
    </Box>
  );
}

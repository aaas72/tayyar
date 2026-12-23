"use client";

import { PROJECT_PATHS, type ProjectList as ProjectListDto } from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ProjectIcon, SearchIcon } from "@/components/icons";
import { Alert, Avatar, Box, EmptyState, Label, LinkButton, Pagination, inputClass } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { canCreateProjects, roleLabel } from "@/lib/roles";
import { useRequireSession } from "@/lib/session";
import { useMessages } from "@/i18n";

export { CREATOR_ROLES } from "@/lib/roles";

/** Projects the caller belongs to; ADMIN and AUDITOR see all (the API filters). */
export function ProjectList() {
  const m = useMessages().pages.projects;
  const info = useRequireSession();
  const [list, setList] = useState<ProjectListDto | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((q: string, p: number) => {
    const params = new URLSearchParams({ page: String(p), ...(q ? { q } : {}) });
    api<ProjectListDto>(`${PROJECT_PATHS.projects}?${params}`).then(
      (res) => {
        setError(null);
        setList(res);
      },
      (err) => setError(messageFor(err)),
    );
  }, []);

  const ready = info !== null;
  // Filter as the user types (ADR-062).
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => {
      setPage(1);
      load(query.trim(), 1);
    }, query ? 250 : 0);
    return () => clearTimeout(t);
  }, [ready, load, query]);

  if (!info) return null;
  const canCreate = canCreateProjects(info.user.systemRole);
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
            {m.yours}
            {list && <span className="ml-2 text-sm font-normal text-muted">{list.total}</span>}
          </h2>
          {canCreate && (
            <LinkButton href="/projects/new" variant="primary" size="sm" leading={<ProjectIcon />}>
              {m.newProject}
            </LinkButton>
          )}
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
            <input aria-label={m.search} className={`${inputClass} pl-8`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={m.searchPlaceholder} />
          </span>
        </form>
      </div>
      {error && (
        <div className="p-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {list && list.items.length === 0 && <EmptyState icon={<ProjectIcon size={24} />} title={m.empty} />}
      {list && list.items.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line text-xs text-muted">
              <tr>
                <th className="px-4 py-2.5 font-semibold">{m.project}</th>
                <th className="px-4 py-2.5 text-right font-semibold">{m.repos}</th>
                <th className="px-4 py-2.5 text-right font-semibold">{m.members}</th>
                <th className="px-4 py-2.5 font-semibold">{m.yourRole}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-muted">
              {list.items.map((p) => (
                <tr key={p.id} data-testid={`project-${p.slug}`}>
                  <td className="px-4 py-3">
                    <span className="flex items-center gap-3">
                      <Avatar name={p.name} size={32} square />
                      <span className="flex min-w-0 flex-col">
                        <Link href={`/projects/${p.slug}`} className="font-semibold text-accent hover:underline">
                          {p.name}
                        </Link>
                        <span className="truncate text-xs text-muted">
                          <span className="font-mono">{p.slug}</span>
                          {p.description && ` · ${p.description}`}
                        </span>
                      </span>
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{p.repoCount}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{p.memberCount}</td>
                  <td className="whitespace-nowrap px-4 py-3">
                    {p.role ? <Label tone="accent">{roleLabel(p.role)}</Label> : <span className="text-xs text-muted">{m.notMember}</span>}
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

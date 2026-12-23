"use client";

import { ADMIN_PATHS, type AdminProjectList } from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ProjectIcon, SearchIcon } from "@/components/icons";
import { Alert, Box, BoxHeader, Button, EmptyState, inputClass, Pagination, RelativeTime } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { useRequireSession } from "@/lib/session";
import { useLocale, useMessages } from "@/i18n";

const ROLES = ["ADMIN", "AUDITOR"] as const;

/** All projects for ADMIN and AUDITOR (Phase 9 plan §3): search by name or path, 50 a page. */
export function AdminProjects() {
  const info = useRequireSession({ roles: [...ROLES] });
  const [list, setList] = useState<AdminProjectList | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const m = useMessages();
  const t = m.admin.projects;
  const { tag } = useLocale();

  const load = useCallback((q: string, p: number) => {
    const params = new URLSearchParams({ page: String(p), ...(q ? { q } : {}) });
    return api<AdminProjectList>(`${ADMIN_PATHS.projects}?${params}`).then(
      (l) => {
        setList(l);
        setError(null);
      },
      (err) => setError(messageFor(err)),
    );
  }, []);

  useEffect(() => {
    if (info) void load("", 1);
  }, [info, load]);

  if (!info) return null;

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = String(new FormData(event.currentTarget).get("q") ?? "").trim();
    setQuery(q);
    setPage(1);
    void load(q, 1);
  }

  const pages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;

  return (
    <div className="flex flex-col gap-4">
      {error && <Alert kind="error">{error}</Alert>}
      <Box>
        <BoxHeader className="justify-between">
          <span className="font-semibold">{list ? t.count(list.total.toLocaleString(tag)) : m.adminSections.projects}</span>
          <form role="search" onSubmit={search} className="flex gap-2" aria-label={t.search}>
            <input name="q" type="search" maxLength={100} defaultValue={query} placeholder={t.nameOrPath} aria-label={t.nameOrPath} className={`${inputClass} h-8 w-56`} />
            <Button type="submit" size="sm" leading={<SearchIcon />}>
              {t.searchButton}
            </Button>
          </form>
        </BoxHeader>
        {list && list.items.length === 0 && (
          <EmptyState icon={<ProjectIcon size={24} />} title={query ? t.noMatch : t.none} />
        )}
        {list && list.items.length > 0 && (
          <table className="w-full table-fixed text-sm">
            <thead className="border-b border-line-muted text-left text-xs text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">{t.project}</th>
                <th className="w-20 px-4 py-2 text-right font-medium">{t.members}</th>
                <th className="w-20 px-4 py-2 text-right font-medium">{t.repos}</th>
                <th className="hidden w-36 px-4 py-2 font-medium sm:table-cell">{t.created}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-muted">
              {list.items.map((p) => (
                <tr key={p.id} className="hover:bg-subtle/60">
                  <td className="px-4 py-2.5">
                    <p className="truncate">
                      <Link href={`/${p.path}`} className="font-semibold text-accent hover:underline">
                        {p.name}
                      </Link>
                      <span className="ml-2 font-mono text-xs text-muted">{p.path}</span>
                    </p>
                    {p.description && <p className="truncate text-xs text-muted">{p.description}</p>}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{p.members}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{p.repositories}</td>
                  <td className="hidden px-4 py-2.5 text-muted sm:table-cell">
                    <RelativeTime value={p.createdAt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Box>
      <Pagination
        page={page}
        pages={pages}
        onPage={(p) => {
          setPage(p);
          void load(query, p);
        }}
      />
    </div>
  );
}

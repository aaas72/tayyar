"use client";

import type { CodeSearchFile, CodeSearchResponse } from "@tayyar/shared";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { FileIcon, SearchIcon } from "@/components/icons";
import { Alert, Box, BoxHeader, Button, EmptyState, Pagination, Spinner } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { blobHref, repoHref } from "@/lib/repo";
import { caseSensitive, qualifierValue, resultCount, searchApi, searchErrorMessage, searchHref, segments, withQualifier } from "@/lib/search";
import { useRequireSession } from "@/lib/session";
import { useMessages } from "@/i18n";
import { fill } from "@/i18n/fill";

type Result = { key: string; data: CodeSearchResponse } | { key: string; error: string };

/**
 * `/search?q=&repo=&p=` (ADR-068 §7, §9): the form, filters on the left
 * (repository and language, with counts), a card per file with the
 * matching lines and the matches highlighted, pages below. `repo` searches
 * inside one repository (its own endpoint: repository.read); without it the
 * search covers the caller's repositories.
 */
export function SearchView() {
  const m = useMessages().pages;
  const info = useRequireSession();
  const params = useSearchParams();
  const router = useRouter();
  const q = params.get("q") ?? "";
  const repo = params.get("repo");
  const page = Math.max(1, Number(params.get("p")) || 1);
  const key = `${repo ?? ""}\n${q}\n${page}`;
  // the box follows the address (back, filters) until the user types
  const [draft, setDraft] = useState({ q, text: q });
  const text = draft.q === q ? draft.text : q;
  const setText = (value: string) => setDraft({ q, text: value });
  const [result, setResult] = useState<Result | null>(null);

  const notFound = m.search.repoNotFound;
  useEffect(() => {
    if (!info || q.trim() === "") return;
    let live = true;
    api<CodeSearchResponse>(searchApi(q, { repo, page })).then(
      (data) => live && setResult({ key, data }),
      (err) => live && setResult({ key, error: err instanceof ApiError ? (err.status === 404 && repo ? notFound : searchErrorMessage(err.code)) : searchErrorMessage("") }),
    );
    return () => {
      live = false;
    };
  }, [info, q, repo, page, key, notFound]);

  if (!info) return null;
  const current = result?.key === key ? result : null;
  const go = (query: string, p = 1) => router.push(searchHref(query, { repo, page: p }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) go(text.trim());
  };
  const exact = caseSensitive(q);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold text-fg">{m.searchTitle}</h1>
      <form role="search" onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-muted">
            <SearchIcon />
          </span>
          <input
            type="search"
            aria-label={m.search.query}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={m.search.placeholder}
            className="h-9 w-full rounded-md border border-line bg-canvas pl-8 pr-3 text-sm text-fg placeholder:text-muted focus:border-accent-emphasis focus:outline-none focus:ring-2 focus:ring-accent-emphasis/30"
          />
        </div>
        <Button
          type="button"
          variant="secondary"
          aria-pressed={exact}
          title={m.search.caseSensitive}
          aria-label={m.search.caseSensitive}
          disabled={!q}
          onClick={() => go(withQualifier(q, "case", exact ? null : "yes"))}
        >
          Aa
        </Button>
        <Button type="submit">{m.search.submit}</Button>
      </form>
      {repo && (
        <p className="text-sm text-muted">
          {fill(m.search.inRepo, {
            repo: (
              <Link href={repoHref(repo)} className="font-semibold text-fg hover:underline">
                {repo}
              </Link>
            ),
            all: (
              <Link href={searchHref(q)} className="text-accent hover:underline">
                {m.search.allRepos}
              </Link>
            ),
          })}
        </p>
      )}

      {q.trim() === "" ? (
        <Help />
      ) : !current ? (
        <Spinner label={m.search.searching} />
      ) : "error" in current ? (
        <Alert>{current.error}</Alert>
      ) : (
        <Results data={current.data} q={q} repo={repo} onPage={(p) => go(q, p)} />
      )}
    </div>
  );
}

function Results({ data, q, repo, onPage }: { data: CodeSearchResponse; q: string; repo: string | null; onPage: (p: number) => void }) {
  const m = useMessages().pages.search;
  const repoFilter = qualifierValue(q, "repo")?.toLowerCase() ?? null;
  const langFilter = qualifierValue(q, "lang")?.toLowerCase() ?? null;
  const pages = Math.ceil(data.total / data.pageSize);
  const toggle = (key: string, value: string, on: boolean) => searchHref(withQualifier(q, key, on ? null : value), { repo });
  return (
    <div className="flex flex-col gap-4 md:flex-row md:items-start">
      <aside aria-label={m.filters} className="flex shrink-0 flex-col gap-4 md:w-56">
        {!repo && data.facets.repositories.length > 0 && (
          <Facet title={m.repo}>
            {data.facets.repositories.map((r) => {
              const name = `${r.namespace}/${r.slug}`;
              const on = repoFilter === name.toLowerCase();
              return <FacetLink key={name} href={toggle("repo", name, on)} on={on} label={name} count={r.count} />;
            })}
          </Facet>
        )}
        {data.facets.languages.length > 0 && (
          <Facet title={m.language}>
            {data.facets.languages.map((l) => {
              const on = langFilter === l.id;
              return <FacetLink key={l.id} href={toggle("lang", l.id, on)} on={on} label={l.name} count={l.count} />;
            })}
          </Facet>
        )}
      </aside>
      <section aria-label={m.results} className="flex min-w-0 flex-1 flex-col gap-3">
        <p className="text-sm font-semibold text-fg" role="status">
          {resultCount(data)}
        </p>
        {data.indexing.length > 0 && (
          <Alert kind="info">
            {m.indexing(data.indexing.join(", "))}
          </Alert>
        )}
        {data.partial.length > 0 && (
          <Alert kind="warning">
            {m.partial(data.partial.join(", "))}
          </Alert>
        )}
        {data.files.length === 0 ? (
          <Box>
            <EmptyState icon={<SearchIcon size={24} />} title={m.noResults}>
              {m.noResultsText}
            </EmptyState>
          </Box>
        ) : (
          data.files.map((f) => <FileResult key={`${f.repository.namespace}/${f.repository.slug}:${f.path}`} file={f} />)
        )}
        <Pagination page={data.page} pages={pages} onPage={onPage} />
      </section>
    </div>
  );
}

function Facet({ title, children }: { title: string; children: ReactNode }) {
  return (
    <nav aria-label={title}>
      <h2 className="px-2 pb-1 text-xs font-semibold uppercase tracking-wider text-muted">{title}</h2>
      <ul className="flex flex-col gap-0.5">{children}</ul>
    </nav>
  );
}

function FacetLink({ href, on, label, count }: { href: string; on: boolean; label: string; count: number }) {
  return (
    <li>
      <Link
        href={href}
        aria-current={on ? "true" : undefined}
        className={`flex items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-inset ${on ? "bg-selected font-semibold text-fg" : "text-fg"}`}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-xs text-muted">{count}</span>
      </Link>
    </li>
  );
}

function FileResult({ file }: { file: CodeSearchFile }) {
  const m = useMessages().pages.search;
  const fullName = `${file.repository.namespace}/${file.repository.slug}`;
  const href = blobHref(fullName, file.repository.defaultBranch, file.path);
  return (
    <Box>
      <BoxHeader className="flex min-w-0 items-center gap-2 text-sm">
        <FileIcon className="shrink-0 text-muted" />
        <Link href={repoHref(fullName)} className="shrink-0 text-muted hover:underline">
          {fullName}
        </Link>
        <span className="text-muted">·</span>
        <Link href={href} className="min-w-0 truncate font-semibold text-accent hover:underline">
          {file.path}
        </Link>
      </BoxHeader>
      <table className="w-full font-mono text-xs leading-5">
        {file.groups.map((g, i) => (
          <tbody key={g.lines[0]?.number ?? i} className={i > 0 ? "border-t border-line-muted" : ""}>
            {g.lines.map((l) => (
              <tr key={l.number}>
                <td className="w-12 select-none px-3 text-right align-top">
                  <Link href={`${href}#L${l.number}`} aria-label={m.line(file.path, l.number)} className="text-muted hover:text-accent">
                    {l.number}
                  </Link>
                </td>
                <td className="whitespace-pre-wrap break-all px-3">
                  {segments(l).map((s, j) =>
                    s.mark ? (
                      <mark key={j} className="rounded-sm bg-attention-subtle font-semibold text-fg ring-1 ring-attention/40">
                        {s.text}
                      </mark>
                    ) : (
                      <span key={j}>{s.text}</span>
                    ),
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
      {file.more && (
        <p className="border-t border-line-muted px-4 py-2 text-xs">
          <Link href={href} className="text-accent hover:underline">
            {m.moreMatches}
          </Link>
        </p>
      )}
    </Box>
  );
}

function Help() {
  const m = useMessages().pages.search;
  return (
    <Box>
      <div className="flex flex-col gap-2 px-4 py-4 text-sm text-fg">
        <p>{m.helpIntro}</p>
        <ul className="list-disc pl-5 text-muted">
          <li>
            {fill(m.helpQualifiers, {
              repo: <code>repo:ekip/site</code>,
              path: <code>path:src/</code>,
              ext: <code>ext:ts</code>,
              lang: <code>lang:python</code>,
            })}
          </li>
          <li>{fill(m.helpCase, { case: <code>case:yes</code>, aa: <strong>Aa</strong> })}</li>
          <li>{m.helpLiteral}</li>
          <li>{fill(m.helpSlash, { key: <kbd>/</kbd> })}</li>
        </ul>
      </div>
    </Box>
  );
}

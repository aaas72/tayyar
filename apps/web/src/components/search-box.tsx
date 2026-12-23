"use client";

import type { Repository } from "@tayyar/shared";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { FileIcon, RepoIcon, SearchIcon } from "@/components/icons";
import { useMessages } from "@/i18n";
import { api } from "@/lib/api";
import { blobHref } from "@/lib/repo";
import { useCurrentRepo } from "@/lib/repo-nav";
import { findFiles, pathsApi, SEARCH_PATH, searchHref } from "@/lib/search";

type Option = { kind: "repo"; repo: Repository } | { kind: "all" } | { kind: "file"; repo: Repository; path: string };

const FILE_SUGGESTIONS = 5;

/**
 * The search box of the top bar (ADR-068 §9): `/` puts the cursor in it.
 * Inside a repository the first choice searches that repository; the list
 * also offers every repository and up to five files whose name matches
 * (default branch). A combobox: arrows move, Enter picks, Escape closes.
 * Below 768 px it is a link to the search page.
 */
export function SearchBox() {
  const m = useMessages();
  const t = m.ui.searchBox;
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const repo = useCurrentRepo(pathname)?.repo ?? null;
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [paths, setPaths] = useState<{ repo: string; list: string[] } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  // narrow screens: the icon opens the search page, keeping the repository scope
  const pageHref = repo ? `${SEARCH_PATH}?${new URLSearchParams({ repo: repo.fullName })}` : SEARCH_PATH;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target;
      if (target instanceof Element && target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], dialog[open]")) return;
      e.preventDefault();
      // below 768 px the box is not shown: go to the search page instead
      const narrow = typeof window.matchMedia === "function" && !window.matchMedia("(min-width: 768px)").matches;
      if (narrow) router.push(pageHref);
      else input.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, pageHref]);

  // file names of the repository, once per repository while the box is in use
  useEffect(() => {
    if (!open || !repo || repo.isEmpty || paths?.repo === repo.fullName) return;
    let live = true;
    api<{ paths: string[] }>(pathsApi(repo.fullName, repo.defaultBranch))
      .then((r) => live && setPaths({ repo: repo.fullName, list: r.paths }))
      .catch(() => live && setPaths({ repo: repo.fullName, list: [] }));
    return () => {
      live = false;
    };
  }, [open, repo, paths?.repo]);

  const term = q.trim();
  const files = repo && term && paths?.repo === repo.fullName ? findFiles(paths.list, term, FILE_SUGGESTIONS) : [];
  const options: Option[] = term ? [...(repo ? [{ kind: "repo" as const, repo }] : []), { kind: "all" }, ...files.map((path) => ({ kind: "file" as const, repo: repo!, path }))] : [];
  const shown = open && options.length > 0;

  const pick = (o: Option) => {
    setOpen(false);
    input.current?.blur();
    if (o.kind === "file") router.push(blobHref(o.repo.fullName, o.repo.defaultBranch, o.path));
    else router.push(searchHref(term, { repo: o.kind === "repo" ? o.repo.fullName : null }));
    setQ("");
  };

  return (
    <>
      <Link href={pageHref} aria-label={t.searchCode} title={t.searchCode} className="flex h-8 w-8 items-center justify-center rounded-md border border-line text-muted hover:text-fg md:hidden">
        <SearchIcon />
      </Link>
      <div className="relative hidden w-full max-w-xs md:block lg:max-w-sm">
        <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-muted">
          <SearchIcon />
        </span>
        <input
          ref={input}
          type="search"
          role="combobox"
          aria-label={repo ? t.searchIn(repo.fullName) : t.searchCode}
          aria-expanded={shown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown ? `${listId}-${active}` : undefined}
          placeholder={repo ? t.thisRepoPlaceholder : t.searchCode}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setOpen(false);
              return;
            }
            if (!shown) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => (a + 1) % options.length);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => (a - 1 + options.length) % options.length);
            } else if (e.key === "Enter") {
              e.preventDefault();
              pick(options[Math.min(active, options.length - 1)]!);
            }
          }}
          className="h-8 w-full rounded-md border border-line bg-canvas pl-8 pr-8 text-sm text-fg placeholder:text-muted focus:border-accent-emphasis focus:outline-none focus:ring-2 focus:ring-accent-emphasis/30"
        />
        {!q && (
          <kbd aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-2 my-auto flex h-5 items-center rounded border border-line px-1.5 font-mono text-[11px] text-muted">
            /
          </kbd>
        )}
        {shown && (
          <ul id={listId} role="listbox" aria-label={t.options} className="absolute right-0 z-40 mt-1.5 w-full min-w-72 overflow-hidden rounded-md border border-line bg-canvas py-1 text-sm shadow-lg shadow-black/10">
            {options.map((o, i) => (
              <li
                key={o.kind === "file" ? `f:${o.path}` : o.kind}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(o)}
                className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 ${i === active ? "bg-accent-emphasis text-on-emphasis" : "text-fg"}`}
              >
                <span className={i === active ? "" : "text-muted"}>{o.kind === "file" ? <FileIcon /> : o.kind === "repo" ? <RepoIcon /> : <SearchIcon />}</span>
                {o.kind === "file" ? (
                  <span className="truncate font-mono text-xs">{o.path}</span>
                ) : (
                  <span className="min-w-0 truncate">
                    <span className="font-semibold">{term}</span>
                    <span className={i === active ? "" : "text-muted"}> — {o.kind === "repo" ? t.inThisRepo : t.allRepos}</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

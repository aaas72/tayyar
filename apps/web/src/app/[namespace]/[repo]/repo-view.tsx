"use client";

import { splitRefPath, type Blame, type Blob, type Readme, type Refs, type ReleaseList, type Repository, type Tree } from "@tayyar/shared";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { BranchIcon, FileIcon, FolderIcon, HistoryIcon, TagIcon } from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { Alert, Avatar, Box, BoxHeader, Label, LinkButton, RelativeTime, inputClass } from "@/components/ui";
import { currentMessages, useMessages } from "@/i18n";
import { ApiError, api, messageFor } from "@/lib/api";
import { canWrite } from "@/lib/edit";
import { blameHref, blobHref, branchesHref, commitHref, commitsHref, decodeSegments, dirName, formatBytes, rawHref, repoApi, resolveRepoPath, shortOid, treeHref } from "@/lib/repo";
import { releaseHref, releasesHref, tagsHref } from "@/lib/release";
import { useRequireSession } from "@/lib/session";
import { useLineTarget } from "@/lib/use-line-target";
import { BlameLines } from "./blame-lines";
import { EmptyRepoHelp } from "./clone-box";
import { CodeOwnersCheck } from "./code-owners-check";
import { FileFinder } from "@/components/file-finder";
import { CodeMenu } from "./code-menu";
import { AddFileMenu, FileActions } from "./edit/file-actions";
import { RepoHeader } from "./repo-header";
import { RepoContributorsSection, RepoLanguagesSection } from "./repo-insights";
import { fill } from "@/i18n/fill";

type Mode = "home" | "tree" | "blob" | "blame";
type Params = { namespace: string; repo: string; spec?: string[] };

const isMarkdown = (name: string) => /\.(md|markdown|mdown)$/i.test(name);

/**
 * Code browser (Phase 4): `/<ns>/<repo>`, `/tree/<ref>/<path>`,
 * `/blob/<ref>/<path>` and `/blame/<ref>/<path>` (Phase 18). Ref names may contain "/", so the URL is split
 * against the repository's branches and tags (longest match first).
 */
export function RepoView({ mode }: { mode: Mode }) {
  const info = useRequireSession();
  const m = useMessages();
  const params = useParams<Params>();
  const fullName = `${params.namespace}/${params.repo}`;
  const [repo, setRepo] = useState<Repository | null>(null);
  const [refs, setRefs] = useState<Refs | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (!info) return;
    Promise.all([api<Repository>(repoApi(fullName)), api<Refs>(`${repoApi(fullName)}/refs`)]).then(
      ([r, f]) => {
        setRepo(r);
        setRefs(f);
      },
      (err) => setFailure(err instanceof ApiError && err.status === 404 ? currentMessages().code.repo.notFound : messageFor(err)),
    );
  }, [info, fullName]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo || !refs) return null;

  const location = locate(mode, params.spec, repo, refs);
  const body =
    refs.branches.length === 0 && refs.tags.length === 0 ? (
      <EmptyRepoHelp repo={repo} />
    ) : !location ? (
      <Alert>{m.code.repo.refNotFound}</Alert>
    ) : (
      <div className="flex min-w-0 flex-col gap-4">
        <LocationBar repo={repo} refs={refs} mode={mode} {...location} />
        {mode === "blob" || mode === "blame" ? (
          <FileView key={`${location.refName}:${location.path}`} repo={repo} blame={mode === "blame"} isBranch={refs.branches.some((b) => b.name === location.refName)} {...location} />
        ) : (
          <DirectoryView key={`${location.refName}:${location.path}`} repo={repo} {...location} />
        )}
      </div>
    );
  return (
    <>
      <RepoHeader repo={repo} active="code" />
      {mode === "home" && location && refs.branches.length + refs.tags.length > 0 ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_296px]">
          {body}
          <About repo={repo} />
        </div>
      ) : (
        body
      )}
    </>
  );
}

/** Right column of the repository home: description, latest release, contributors and languages (ADR-079; clone addresses are in the "Code" menu, ADR-063). */
function About({ repo }: { repo: Repository }) {
  const t = useMessages().code.home;
  const [releases, setReleases] = useState<ReleaseList | null>(null);
  useEffect(() => {
    api<ReleaseList>(`${repoApi(repo.fullName)}/releases?page=1`).then(setReleases, () => setReleases(null));
  }, [repo.fullName]);
  const latest = releases?.latest ?? null;
  const published = releases?.items.filter((r) => !r.draft).length ?? 0;
  return (
    <aside className="flex flex-col gap-5 lg:order-last" aria-label={t.about}>
      <section className="flex flex-col gap-2 text-sm">
        <h3 className="font-semibold">{t.about}</h3>
        <p className={repo.description ? "" : "italic text-muted"}>{repo.description || t.noDescription}</p>
        <div className="mt-1 flex flex-wrap gap-1.5">
          <Label>{repo.namespaceKind === "USER" ? t.personal : t.project}</Label>
          {repo.isArchived && <Label tone="attention">{t.archived}</Label>}
        </div>
      </section>
      <section className="flex flex-col gap-2 border-t border-line pt-4 text-sm" aria-label={t.releases}>
        <h3 className="font-semibold">
          <Link href={releasesHref(repo.fullName)} className="hover:text-accent">
            {t.releases}
          </Link>
        </h3>
        {latest ? (
          <Link href={releaseHref(repo.fullName, latest.tagName)} className="flex items-start gap-2 hover:text-accent" data-testid="latest-release">
            <TagIcon className="mt-0.5 text-success" />
            <span className="flex min-w-0 flex-col">
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="truncate font-semibold">{latest.title}</span>
                <Label tone="success">{t.latest}</Label>
              </span>
              <span className="font-mono text-xs text-muted">{latest.tagName}</span>
            </span>
          </Link>
        ) : (
          <p className="italic text-muted">{published > 0 ? t.noStable : t.noReleases}</p>
        )}
      </section>
      {!repo.isEmpty && <RepoContributorsSection fullName={repo.fullName} />}
      {!repo.isEmpty && <RepoLanguagesSection fullName={repo.fullName} />}
    </aside>
  );
}

function locate(mode: Mode, spec: string[] | undefined, repo: Repository, refs: Refs): { refName: string; path: string } | null {
  if (mode === "home") return { refName: repo.defaultBranch, path: "" };
  const segments = decodeSegments(spec);
  if (!segments) return null;
  const split = splitRefPath(segments, {
    branches: new Set(refs.branches.map((b) => b.name)),
    tags: new Set(refs.tags.map((t) => t.name)),
  });
  return split && { refName: split.ref, path: split.path };
}

function LocationBar({ repo, refs, mode, refName, path }: { repo: Repository; refs: Refs; mode: Mode; refName: string; path: string }) {
  const router = useRouter();
  const m = useMessages();
  const t = m.code.tree;
  const parts = path ? path.split("/") : [];
  const known = refs.branches.some((b) => b.name === refName) || refs.tags.some((t) => t.name === refName);
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <label className="relative flex items-center">
        <BranchIcon className="pointer-events-none absolute left-2.5 text-muted" />
        <select
          aria-label={t.refPicker}
          value={refName}
          className={`${inputClass} w-auto max-w-64 cursor-pointer bg-subtle py-1 pl-8 font-medium`}
          onChange={(e) => router.push(treeHref(repo.fullName, e.target.value))}
        >
          {!known && <option value={refName}>{refName.slice(0, 12)}</option>}
          <optgroup label={t.branches}>
            {refs.branches.map((b) => (
              <option key={`b:${b.name}`} value={b.name}>
                {b.name}
              </option>
            ))}
          </optgroup>
          {refs.tags.length > 0 && (
            <optgroup label={t.tags}>
              {refs.tags.map((t) => (
                <option key={`t:${t.name}`} value={t.name}>
                  {t.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      {mode === "home" && (
        <span className="flex items-center gap-3 text-muted">
          <Link href={branchesHref(repo.fullName)} className="flex items-center gap-1.5 hover:text-accent">
            <BranchIcon /> {fill(refs.branches.length === 1 ? t.branchCount.one : t.branchCount.other, { n: <strong className="text-fg">{refs.branches.length}</strong> })}
          </Link>
          <Link href={tagsHref(repo.fullName)} className="flex items-center gap-1.5 hover:text-accent">
            <TagIcon /> {fill(refs.tags.length === 1 ? t.tagCount.one : t.tagCount.other, { n: <strong className="text-fg">{refs.tags.length}</strong> })}
          </Link>
        </span>
      )}
      <span className="order-last ml-auto flex items-center gap-1">
        {mode === "blob" || mode === "blame" ? (
          <LinkButton href={commitsHref(repo.fullName, refName, path)} size="sm" variant="invisible" leading={<HistoryIcon />}>
            {m.code.repo.history}
          </LinkButton>
        ) : (
          <>
            <FileFinder repo={repo} refName={refName} />
            {canWrite(repo) && refs.branches.some((b) => b.name === refName) && <AddFileMenu repo={repo} branch={refName} dir={path} />}
            <CodeMenu repo={repo} refName={refName} />
          </>
        )}
      </span>
      {parts.length > 0 && (
        <nav aria-label={t.path} className="flex min-w-0 flex-wrap items-center gap-1 text-base">
          <Link href={treeHref(repo.fullName, refName)} className="font-semibold text-accent hover:underline">
            {repo.slug}
          </Link>
          {parts.map((part, i) => {
            const sub = parts.slice(0, i + 1).join("/");
            const last = i === parts.length - 1;
            return (
              <span key={sub} className="flex items-center gap-1">
                <span className="text-muted">/</span>
                {last ? (
                  <span aria-current="page" className="font-semibold">
                    {part}
                  </span>
                ) : (
                  <Link href={treeHref(repo.fullName, refName, sub)} className="text-accent hover:underline">
                    {part}
                  </Link>
                )}
              </span>
            );
          })}
        </nav>
      )}
    </div>
  );
}

function DirectoryView({ repo, refName, path }: { repo: Repository; refName: string; path: string }) {
  const router = useRouter();
  const m = useMessages();
  const [tree, setTree] = useState<Tree | null>(null);
  const [readme, setReadme] = useState<Readme | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const query = new URLSearchParams({ ref: refName, path });
    api<Tree>(`${repoApi(repo.fullName)}/tree?${query}`).then(setTree, (err) => {
      // A file path under /tree: show it as a file.
      if (err instanceof ApiError && err.code === "not_a_directory") router.replace(blobHref(repo.fullName, refName, path));
      else setError(messageFor(err));
    });
    api<Readme>(`${repoApi(repo.fullName)}/readme?${query}`).then(setReadme, () => setReadme(null));
  }, [repo.fullName, refName, path, router]);

  if (error) return <Alert>{error}</Alert>;
  if (!tree) return null;
  return (
    <>
      <Box>
        <BoxHeader className="justify-between">
          <span className="flex min-w-0 items-center gap-2">
            <Avatar name={tree.commit.authorName} size={20} />
            <span className="font-semibold">{tree.commit.authorName}</span>
            <Link href={commitHref(repo.fullName, tree.commit.oid)} className="truncate text-muted hover:text-accent hover:underline">
              {tree.commit.subject}
            </Link>
          </span>
          <span className="flex shrink-0 items-center gap-2 text-xs text-muted" title={tree.commit.oid}>
            <Link href={commitHref(repo.fullName, tree.commit.oid)} className="font-mono hover:text-accent hover:underline">
              {shortOid(tree.commit.oid)}
            </Link>
            <span>·</span>
            <RelativeTime value={tree.commit.authoredAt} />
            <Link href={commitsHref(repo.fullName, refName, path)} className="ml-2 flex items-center gap-1 font-semibold text-fg hover:text-accent">
              <HistoryIcon /> {m.code.repo.history}
            </Link>
          </span>
        </BoxHeader>
        <table className="w-full text-sm">
          <tbody className="divide-y divide-line-muted">
            {path && (
              <tr className="hover:bg-subtle">
                <td className="px-4 py-2" colSpan={2}>
                  <Link href={treeHref(repo.fullName, refName, dirName(path))} className="font-mono text-accent hover:underline" aria-label={m.code.tree.parent}>
                    ..
                  </Link>
                </td>
              </tr>
            )}
            {tree.entries.map((e) => (
              <tr key={e.name} data-testid={`entry-${e.name}`} className="hover:bg-subtle">
                <td className="px-4 py-2">
                  <span className="flex items-center gap-2.5">
                    {e.kind === "tree" ? <FolderIcon className="text-accent" /> : <FileIcon className="text-muted" />}
                    {e.kind === "submodule" ? (
                      <span title={`Submodule @ ${e.oid}`}>
                        {e.name} <span className="font-mono text-xs text-muted">@ {e.oid.slice(0, 10)}</span>
                      </span>
                    ) : (
                      <Link href={e.kind === "tree" ? treeHref(repo.fullName, refName, e.path) : blobHref(repo.fullName, refName, e.path)} className="hover:text-accent hover:underline">
                        {e.name}
                        {e.kind === "symlink" && <span className="ml-1 text-muted">↪</span>}
                      </Link>
                    )}
                  </span>
                </td>
                <td className="px-4 py-2 text-right text-xs text-muted">{e.kind === "blob" ? formatBytes(e.size) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {tree.truncated && (
          <p className="border-t border-line px-4 py-2 text-xs text-muted">
            {m.code.tree.truncated(tree.entries.length)}
          </p>
        )}
      </Box>
      {readme && <ReadmeView repo={repo} refName={refName} readme={readme} />}
    </>
  );
}

function ReadmeView({ repo, refName, readme }: { repo: Repository; refName: string; readme: Readme }) {
  const m = useMessages();
  return (
    <section className="overflow-hidden rounded-md border border-line bg-canvas" aria-label="README">
      <h2 className="flex items-center gap-2 border-b border-line bg-subtle px-4 py-2.5 text-sm font-semibold">
        <FileIcon className="text-muted" />
        {readme.name}
      </h2>
      <div className="px-6 py-5 lg:px-8">
        {readme.content === null ? (
          <p className="text-sm text-muted">{m.code.tree.readmeTooLarge}</p>
        ) : readme.markdown ? (
          <Markdown resolve={repoResolver(repo, refName, dirName(readme.path))}>{readme.content}</Markdown>
        ) : (
          <pre className="whitespace-pre-wrap font-mono text-xs">{readme.content}</pre>
        )}
      </div>
    </section>
  );
}

/** Relative README links open in the browser, relative images load from /raw (same origin). */
function repoResolver(repo: Repository, refName: string, baseDir: string) {
  return (url: string, kind: "link" | "image") => {
    const target = resolveRepoPath(baseDir, url);
    if (target === null) return null;
    return kind === "image" ? rawHref(repo.fullName, refName, target) : blobHref(repo.fullName, refName, target);
  };
}

function FileView({ repo, refName, path, isBranch, blame: blameMode }: { repo: Repository; refName: string; path: string; isBranch: boolean; blame: boolean }) {
  const router = useRouter();
  const t = useMessages().code.blob;
  const [blob, setBlob] = useState<Blob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState(false);
  const [blame, setBlame] = useState<{ result: Blame } | { error: string } | null>(null);
  const query = new URLSearchParams({ ref: refName, path }).toString();

  useEffect(() => {
    api<Blob>(`${repoApi(repo.fullName)}/blob?${query}`).then(setBlob, (err) => {
      // A directory under /blob (e.g. a relative README link): show it as a directory.
      if (err instanceof ApiError && err.code === "not_a_file") router.replace(treeHref(repo.fullName, refName, path));
      else setError(messageFor(err));
    });
  }, [repo.fullName, refName, path, query, router]);

  const textFile = blob?.display === "text";
  useEffect(() => {
    if (!blameMode || !textFile) return;
    api<Blame>(`${repoApi(repo.fullName)}/blame?${query}`).then(
      (result) => setBlame({ result }),
      (err) => setBlame({ error: messageFor(err) }),
    );
  }, [blameMode, textFile, repo.fullName, query]);

  if (error) return <Alert>{error}</Alert>;
  if (!blob) return null;
  const raw = rawHref(repo.fullName, refName, path);
  const markdown = blob.display === "text" && isMarkdown(blob.name);
  const switchClass = (active: boolean) =>
    `inline-flex h-7 items-center px-2.5 ${active ? "bg-canvas font-semibold text-fg shadow-sm ring-1 ring-inset ring-line" : "font-medium text-muted hover:text-fg"}`;
  return (
    <>
      <CodeOwnersCheck fullName={repo.fullName} refName={refName} path={path} />
      <section className="overflow-hidden rounded-md border border-line bg-canvas">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-line bg-subtle px-4 py-1.5 text-xs">
          <span className="flex items-center gap-2">
            <FileIcon className="text-muted" />
            <span className="font-mono font-semibold">{blob.name}</span>
            {blob.size !== null && <span className="text-muted">{formatBytes(blob.size)}</span>}
          </span>
          <span className="flex items-center gap-2">
            {blob.display === "text" && (
              <nav aria-label={t.view} className="inline-flex overflow-hidden rounded-md border border-line bg-inset" data-testid="view-switch">
                <Link href={blobHref(repo.fullName, refName, path)} aria-current={blameMode ? undefined : "page"} className={switchClass(!blameMode)}>
                  {t.code}
                </Link>
                <Link href={blameHref(repo.fullName, refName, path)} aria-current={blameMode ? "page" : undefined} className={`border-l border-line ${switchClass(blameMode)}`}>
                  {t.blame}
                </Link>
              </nav>
            )}
            {markdown && !blameMode && (
              <button
                type="button"
                className="h-7 rounded-md border border-line bg-canvas px-2.5 font-medium hover:bg-inset"
                onClick={() => setSource(!source)}
              >
                {source ? t.rendered : t.source}
              </button>
            )}
            {isBranch && canWrite(repo) && blob.display !== "submodule" && blob.display !== "symlink" && (
              <FileActions repo={repo} branch={refName} path={path} editable={blob.display === "text"} />
            )}
            {blob.display !== "submodule" && (
              <a href={raw} className="inline-flex h-7 items-center rounded-md border border-line bg-canvas px-2.5 font-medium hover:bg-inset">
                {t.raw}
              </a>
            )}
          </span>
        </div>
        <div className="overflow-x-auto">
          {blameMode && blob.display === "text" ? (
            blame === null ? (
              <p className="px-4 py-3 text-sm text-muted">{t.blameLoading}</p>
            ) : "error" in blame ? (
              <div className="p-4">
                <Alert>{blame.error}</Alert>
              </div>
            ) : blame.result.lines.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted">{t.empty}</p>
            ) : (
              <BlameLines fullName={repo.fullName} blame={blame.result} />
            )
          ) : blob.display === "text" && blob.content !== null ? (
            markdown && !source ? (
              <div className="px-6 py-5 lg:px-8">
                <Markdown resolve={repoResolver(repo, refName, dirName(path))}>{blob.content}</Markdown>
              </div>
            ) : (
              <CodeLines text={blob.content} />
            )
          ) : blob.display === "image" ? (
            <div className="p-4">
              {/* eslint-disable-next-line @next/next/no-img-element -- same-origin /raw, sandboxed */}
              <img src={raw} alt={blob.name} className="max-w-full" />
            </div>
          ) : blob.display === "symlink" ? (
            <p className="px-4 py-3 text-sm">
              {fill(t.symlink, { target: <span className="font-mono">{blob.content ?? t.unreadable}</span> })}
            </p>
          ) : blob.display === "submodule" ? (
            <p className="px-4 py-3 text-sm">
              {fill(t.submodule, { oid: <span className="font-mono">{blob.content}</span> })}
            </p>
          ) : (
            <p className="px-4 py-3 text-sm">
              {blob.display === "too_large" ? t.tooLarge : t.binary}{" "}
              <a href={raw} className="text-accent hover:underline">
                {t.download}
              </a>
            </p>
          )}
        </div>
      </section>
    </>
  );
}

function CodeLines({ text }: { text: string }) {
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  const target = useLineTarget();
  return (
    <table className="w-full font-mono text-xs leading-5" data-testid="code">
      <tbody>
        {lines.map((line, i) => (
          <tr key={i} id={`L${i + 1}`} aria-current={target === i + 1 ? "location" : undefined} className={target === i + 1 ? "bg-attention-subtle" : "hover:bg-attention-subtle/60"}>
            <td className="w-12 select-none px-3 text-right align-top text-muted">{i + 1}</td>
            <td className="whitespace-pre px-3">{line}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

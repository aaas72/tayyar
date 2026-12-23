"use client";

import { defaultCommitMessage, encodeEditedText, writablePath, type EditContext, type FileChange, type Repository, type WebCommitResponse } from "@tayyar/shared";
import { useRouter } from "next/navigation";
import { useEffect, useState, type MouseEvent } from "react";
import { CommitDialog } from "@/components/commit-dialog";
import { DiffView } from "@/components/diff-view";
import { BranchIcon } from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { Alert, Button, LinkButton, inputClass } from "@/components/ui";
import { useLocale, useMessages } from "@/i18n";
import { NOT_EDITABLE, lineDiff } from "@/lib/edit";
import { pullHref } from "@/lib/pull";
import { blobHref, compareHref, dirName, treeHref } from "@/lib/repo";
import { RepoHeader } from "../repo-header";
import { fill } from "@/i18n/fill";
import { CodeEditor } from "./code-editor";
import { useEditTarget } from "./use-edit-target";

type Tab = "edit" | "preview" | "changes";
const isMarkdown = (name: string) => /\.(md|markdown|mdown)$/i.test(name);
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** /<ns>/<repo>/edit/<branch>/<path> and /new/<branch>/<folder> (ADR-067 §10). */
export function EditPage({ mode }: { mode: "edit" | "new" }) {
  const { info, repo, location, context, failure } = useEditTarget();
  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo || !location || !context) return null;
  return (
    <>
      <RepoHeader repo={repo} active="code" />
      {/* Next.js keeps a visited page alive (hidden); when it comes back on a moved branch, the form starts over. */}
      <FileEditor key={`${context.branch}:${context.headOid}:${location.path}`} repo={repo} context={context} mode={mode} path={location.path} />
    </>
  );
}

/** Where to go after a commit: the file on the branch, or the pull request that carries it. */
export function afterCommit(fullName: string, base: string, result: WebCommitResponse, view: string): string {
  if (result.branch === base) return view;
  return result.pullRequest !== null ? pullHref(fullName, result.pullRequest) : compareHref(fullName, base, result.branch);
}

export function FileEditor({ repo, context, mode, path }: { repo: Repository; context: EditContext; mode: "edit" | "new"; path: string }) {
  const router = useRouter();
  const m = useMessages();
  const t = m.code.edit;
  const { locale } = useLocale();
  const branch = context.branch ?? "";
  const file = mode === "edit" ? context.file : null;
  const original = file?.content ?? "";
  const startPath = mode === "edit" ? path : path ? `${path}/` : "";
  const [target, setTarget] = useState(startPath);
  const [text, setText] = useState(original);
  const [tab, setTab] = useState<Tab>("edit");
  const [dialog, setDialog] = useState(false);
  const [saved, setSaved] = useState(false);

  const normalized = writablePath(target.trim());
  const dirty = text !== original || (mode === "edit" && target.trim() !== path) || (mode === "new" && normalized !== null);
  const back = mode === "edit" ? blobHref(repo.fullName, branch, path) : treeHref(repo.fullName, branch, path);

  // The browser asks before leaving a page with unsaved changes (reload, close, address bar).
  useEffect(() => {
    if (!dirty || saved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, saved]);

  if (!context.canCommit) {
    return (
      <Alert>
        {context.branch === null ? t.onlyBranches : m.code.repo.noWriteAccess}{" "}
        <a href={back} className="underline">
          {m.code.repo.goBack}
        </a>
      </Alert>
    );
  }
  if (mode === "edit" && file === null) {
    return (
      <Alert>
        {t.noSuchFile}{" "}
        <a href={treeHref(repo.fullName, branch, dirName(path))} className="underline">
          {t.backToFolder}
        </a>
      </Alert>
    );
  }
  if (file && !file.editable) {
    return (
      <Alert>
        {NOT_EDITABLE[file.reason ?? "binary"]} {t.notEditableHint}{" "}
        <a href={back} className="underline">
          {t.backToFile}
        </a>
      </Alert>
    );
  }

  const name = normalized ? baseName(normalized) : "";
  const moved = mode === "edit" && normalized !== null && normalized !== path;
  const changes = (): FileChange[] => [
    {
      op: "put",
      path: normalized!,
      ...(moved ? { from: path } : {}),
      ...(mode === "new" ? { create: true } : {}),
      encoding: "utf8",
      content: encodeEditedText(text, file),
    },
  ];
  const message =
    mode === "new"
      ? defaultCommitMessage("create", name, 1, locale)
      : moved && text === original
        ? defaultCommitMessage("move", baseName(path), 1, locale)
        : defaultCommitMessage("update", name, 1, locale);
  const tabs = [
    { key: "edit" as const, label: mode === "new" ? t.tabNew : t.tabEdit },
    ...(isMarkdown(name || path) ? [{ key: "preview" as const, label: t.tabPreview }] : []),
    { key: "changes" as const, label: t.tabChanges },
  ];
  const leave = (e: MouseEvent) => {
    if (dirty && !window.confirm(t.confirmLeave)) e.preventDefault();
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex min-w-0 flex-1 items-center gap-2 text-sm">
          <span className="font-semibold text-accent">{repo.slug}</span>
          <span className="text-muted">/</span>
          <input
            aria-label={t.path}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder={t.pathPlaceholder}
            className={`${inputClass} max-w-xl font-mono`}
            aria-invalid={target.trim() !== "" && normalized === null}
            autoFocus={mode === "new"}
          />
          <span className="flex shrink-0 items-center gap-1 text-muted">
            <BranchIcon /> <span className="font-mono">{branch}</span>
          </span>
        </span>
        <span className="flex items-center gap-2">
          <LinkButton href={back} variant="secondary" onClick={leave}>
            {m.code.repo.cancel}
          </LinkButton>
          <Button onClick={() => setDialog(true)} disabled={!dirty || normalized === null}>
            {m.code.repo.saveChanges}
          </Button>
        </span>
      </div>
      {target.trim() !== "" && normalized === null && (
        <p className="text-xs text-danger" role="alert">
          {t.invalidPath}
        </p>
      )}
      {!context.directAllowed && (
        <Alert kind="info">
          {fill(t.protectedBranch, { branch: <span className="font-mono">{branch}</span> })}
        </Alert>
      )}
      <section className="overflow-hidden rounded-md border border-line">
        <div className="border-b border-line bg-subtle px-2">
          <div role="tablist" aria-label={t.editor} className="-mb-px flex gap-1">
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={`border-b-2 px-2 pb-2 pt-2.5 text-sm ${tab === t.key ? "border-brand font-semibold text-fg" : "border-transparent text-muted hover:border-line hover:text-fg"}`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        {tab === "edit" && <CodeEditor value={text} onChange={setText} label={t.content} />}
        {tab === "preview" && (
          <div className="px-6 py-5 lg:px-8">
            <Markdown>{text}</Markdown>
          </div>
        )}
        {tab === "changes" && (
          <div className="p-3">
            {dirty ? (
              <DiffView diff={lineDiff(mode === "edit" ? path : null, normalized ?? (target.trim() || path), original, text)} />
            ) : (
              <p className="px-1 py-2 text-sm text-muted">{t.noChanges}</p>
            )}
          </div>
        )}
      </section>
      {dialog && (
        <CommitDialog
          open={dialog}
          onClose={() => setDialog(false)}
          fullName={repo.fullName}
          context={context}
          defaultMessage={message}
          changes={changes}
          onDone={(result) => {
            setSaved(true);
            router.push(afterCommit(repo.fullName, branch, result, blobHref(repo.fullName, result.branch, normalized ?? dirName(path))));
          }}
        />
      )}
    </div>
  );
}

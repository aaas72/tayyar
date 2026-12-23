"use client";

import { defaultCommitMessage, writablePath, type EditContext, type FileChange, type Repository } from "@tayyar/shared";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { CommitDialog } from "@/components/commit-dialog";
import { BranchIcon, FileIcon, UploadIcon, XIcon } from "@/components/icons";
import { Alert, Button, IconButton, LinkButton } from "@/components/ui";
import { useLocale, useMessages } from "@/i18n";
import { limitsText, toBase64 } from "@/lib/edit";
import { formatBytes, treeHref } from "@/lib/repo";
import { afterCommit } from "../edit/file-editor";
import { useEditTarget } from "../edit/use-edit-target";
import { fill } from "@/i18n/fill";
import { RepoHeader } from "../repo-header";

/** A chosen file and where it goes, relative to the upload folder. */
export interface Picked {
  file: File;
  relative: string;
}

/** /<ns>/<repo>/upload/<branch>/<folder> (ADR-067 §10). */
export function UploadPage() {
  const { info, repo, location, context, failure } = useEditTarget();
  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo || !location || !context) return null;
  return (
    <>
      <RepoHeader repo={repo} active="code" />
      <UploadView key={`${context.branch}:${context.headOid}:${location.path}`} repo={repo} context={context} dir={location.path} />
    </>
  );
}

/** Files of a dropped folder, read recursively (the browser hands over entries). */
async function entryFiles(entry: FileSystemEntry, prefix: string): Promise<Picked[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    return [{ file, relative: `${prefix}${entry.name}` }];
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children: FileSystemEntry[] = [];
  // readEntries returns the entries in batches; an empty batch is the end.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) break;
    children.push(...batch);
  }
  const nested = await Promise.all(children.map((c) => entryFiles(c, `${prefix}${entry.name}/`)));
  return nested.flat();
}

export function UploadView({ repo, context, dir }: { repo: Repository; context: EditContext; dir: string }) {
  const router = useRouter();
  const m = useMessages();
  const t = m.code.upload;
  const { locale } = useLocale();
  const branch = context.branch ?? "";
  const [picked, setPicked] = useState<Picked[]>([]);
  const [dragging, setDragging] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [saved, setSaved] = useState(false);
  const folderInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Not in React's attribute list; lets the second picker choose a whole folder.
    folderInput.current?.setAttribute("webkitdirectory", "");
  }, []);

  useEffect(() => {
    if (picked.length === 0 || saved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [picked.length, saved]);

  const back = treeHref(repo.fullName, branch, dir);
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

  const add = (files: Picked[]) =>
    setPicked((current) => {
      // the same target path twice: the later choice wins
      const byPath = new Map(current.map((p) => [p.relative, p]));
      for (const f of files) byPath.set(f.relative, f);
      return [...byPath.values()];
    });
  const fromInput = (list: FileList | null) => add([...(list ?? [])].map((file) => ({ file, relative: file.webkitRelativePath || file.name })));
  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const entries = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry?.() ?? null);
    if (entries.length > 0 && entries.every((x) => x !== null)) add((await Promise.all(entries.map((x) => entryFiles(x!, "")))).flat());
    else fromInput(e.dataTransfer.files);
  };

  const { limits } = context;
  const target = (p: Picked) => writablePath(dir ? `${dir}/${p.relative}` : p.relative);
  const total = picked.reduce((sum, p) => sum + p.file.size, 0);
  const problems = [
    ...(picked.length > limits.files ? [t.tooMany(limits.files, picked.length)] : []),
    ...(total > limits.totalBytes ? [t.tooBig(formatBytes(total), formatBytes(limits.totalBytes))] : []),
  ];
  const invalid = picked.filter((p) => target(p) === null || p.file.size > limits.fileBytes);
  const ready = picked.length > 0 && problems.length === 0 && invalid.length === 0;
  const changes = async (): Promise<FileChange[]> =>
    Promise.all(picked.map(async (p) => ({ op: "put" as const, path: target(p)!, encoding: "base64" as const, content: await toBase64(p.file) })));

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <UploadIcon /> {t.heading}
          <span className="font-mono text-sm font-normal text-muted">
            {repo.slug}/{dir}
          </span>
          <span className="flex items-center gap-1 text-sm font-normal text-muted">
            <BranchIcon /> <span className="font-mono">{branch}</span>
          </span>
        </h2>
        <span className="flex items-center gap-2">
          <LinkButton href={back} variant="secondary">
            {m.code.repo.cancel}
          </LinkButton>
          <Button onClick={() => setDialog(true)} disabled={!ready}>
            {m.code.repo.saveChanges}
          </Button>
        </span>
      </div>
      {!context.directAllowed && (
        <Alert kind="info">
          {fill(t.protectedBranch, { branch: <span className="font-mono">{branch}</span> })}
        </Alert>
      )}
      <div
        data-testid="drop-zone"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex flex-col items-center gap-3 rounded-md border-2 border-dashed px-4 py-10 text-center text-sm ${dragging ? "border-accent-emphasis bg-accent-subtle" : "border-line bg-subtle"}`}
      >
        <UploadIcon size={32} className="text-muted" />
        <p>{t.drop}</p>
        <p className="flex flex-wrap justify-center gap-2">
          <label className="cursor-pointer font-semibold text-accent hover:underline">
            {t.chooseFiles}
            <input type="file" multiple className="sr-only" onChange={(e) => fromInput(e.target.files)} />
          </label>
          <span className="text-muted">{t.or}</span>
          <label className="cursor-pointer font-semibold text-accent hover:underline">
            {t.chooseFolder}
            <input ref={folderInput} type="file" multiple className="sr-only" onChange={(e) => fromInput(e.target.files)} />
          </label>
        </p>
        <p className="text-xs text-muted">{limitsText(limits)} {t.replaces}</p>
      </div>
      {problems.map((p) => (
        <Alert key={p}>{p}</Alert>
      ))}
      {picked.length > 0 && (
        <ul className="divide-y divide-line-muted rounded-md border border-line text-sm" aria-label={t.picked}>
          {picked.map((p) => {
            const bad = target(p) === null ? t.invalidPath : p.file.size > limits.fileBytes ? t.fileTooLarge : null;
            return (
              <li key={p.relative} className="flex items-center gap-2 px-3 py-1.5">
                <FileIcon className="text-muted" />
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{p.relative}</span>
                {bad && <span className="text-xs font-semibold text-danger">{bad}</span>}
                <span className="text-xs text-muted">{formatBytes(p.file.size)}</span>
                <IconButton label={t.remove(p.relative)} icon={<XIcon />} onClick={() => setPicked((c) => c.filter((x) => x !== p))} />
              </li>
            );
          })}
        </ul>
      )}
      {dialog && (
        <CommitDialog
          open={dialog}
          onClose={() => setDialog(false)}
          fullName={repo.fullName}
          context={context}
          defaultMessage={defaultCommitMessage("upload", picked[0]?.relative.split("/").pop() ?? "", picked.length, locale)}
          changes={changes}
          onDone={(result) => {
            setSaved(true);
            router.push(afterCommit(repo.fullName, branch, result, treeHref(repo.fullName, result.branch, dir)));
          }}
        />
      )}
    </div>
  );
}

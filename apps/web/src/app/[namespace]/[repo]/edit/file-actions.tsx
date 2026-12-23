"use client";

import { defaultCommitMessage, type EditContext, type Repository } from "@tayyar/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CommitDialog } from "@/components/commit-dialog";
import { ChevronDownIcon, FileIcon, PencilIcon, PlusIcon, TrashIcon, UploadIcon } from "@/components/icons";
import { IconButton, Menu, menuItemClass } from "@/components/ui";
import { useLocale, useMessages } from "@/i18n";
import { api, messageFor } from "@/lib/api";
import { editContextApi, editHref, newFileHref, uploadHref } from "@/lib/edit";
import { dirName, treeHref } from "@/lib/repo";
import { afterCommit } from "./file-editor";

/** "Dosya ekle" on a folder of a branch (ADR-067 §10). */
export function AddFileMenu({ repo, branch, dir }: { repo: Repository; branch: string; dir: string }) {
  const t = useMessages().code.edit;
  return (
    <Menu
      label={t.addFile}
      summaryClassName="h-8 gap-1.5 border border-line bg-canvas px-3 text-sm font-medium shadow-sm hover:bg-subtle"
      summary={
        <>
          <PlusIcon /> {t.addFile} <ChevronDownIcon />
        </>
      }
    >
      <Link href={newFileHref(repo.fullName, branch, dir)} className={menuItemClass}>
        <FileIcon /> {t.newFile}
      </Link>
      <Link href={uploadHref(repo.fullName, branch, dir)} className={menuItemClass}>
        <UploadIcon /> {t.upload}
      </Link>
    </Menu>
  );
}

/** Edit and delete on a file of a branch; the edit context is fetched when deleting starts. */
export function FileActions({ repo, branch, path, editable }: { repo: Repository; branch: string; path: string; editable: boolean }) {
  const router = useRouter();
  const t = useMessages().code.edit;
  const { locale } = useLocale();
  const [context, setContext] = useState<EditContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const name = path.slice(path.lastIndexOf("/") + 1);

  const startDelete = () => {
    setError(null);
    api<EditContext>(editContextApi(repo.fullName, branch, path)).then(setContext, (err) => setError(messageFor(err)));
  };

  return (
    <>
      {editable && (
        <Link href={editHref(repo.fullName, branch, path)} aria-label={t.editFile} title={t.editFile} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-inset hover:text-fg">
          <PencilIcon />
        </Link>
      )}
      <IconButton label={t.deleteFile} size="sm" icon={<TrashIcon />} onClick={startDelete} />
      {error && (
        <span role="alert" className="text-danger">
          {error}
        </span>
      )}
      {context && (
        <CommitDialog
          open
          title={t.deleteFile}
          onClose={() => setContext(null)}
          fullName={repo.fullName}
          context={context}
          defaultMessage={defaultCommitMessage("delete", name, 1, locale)}
          changes={() => [{ op: "delete", path }]}
          onDone={(result) => {
            setContext(null);
            router.push(afterCommit(repo.fullName, branch, result, treeHref(repo.fullName, result.branch, dirName(path))));
          }}
        />
      )}
    </>
  );
}

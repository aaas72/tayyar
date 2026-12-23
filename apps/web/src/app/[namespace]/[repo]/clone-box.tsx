"use client";

import type { Repository } from "@tayyar/shared";
import { useState } from "react";
import { CheckIcon, CopyIcon, FileIcon, UploadIcon } from "@/components/icons";
import { IconButton, LinkButton, TextLink } from "@/components/ui";
import { useMessages } from "@/i18n";
import { canWrite, newFileHref, uploadHref } from "@/lib/edit";
import { fill } from "@/i18n/fill";

/** Clone addresses (ADR-040 §13). HTTPS uses a username and a PAT with a repository scope as the password. */
export function CloneBox({ repo }: { repo: Repository }) {
  const t = useMessages().code.clone;
  const [kind, setKind] = useState<"https" | "ssh">("https");
  const [copied, setCopied] = useState(false);
  const url = kind === "ssh" && repo.cloneUrls.ssh ? repo.cloneUrls.ssh : repo.cloneUrls.https;
  const tab = (on: boolean) =>
    `rounded-md px-2.5 py-1 text-xs font-medium ${on ? "bg-canvas text-fg shadow-sm ring-1 ring-line" : "text-muted hover:text-fg"}`;
  return (
    <section className="flex flex-col gap-2 text-sm" aria-label={t.heading}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">{t.heading}</span>
        <div className="flex gap-0.5 rounded-md bg-inset p-0.5">
          <button type="button" className={tab(kind === "https")} aria-pressed={kind === "https"} onClick={() => setKind("https")}>
            HTTPS
          </button>
          {repo.cloneUrls.ssh && (
            <button type="button" className={tab(kind === "ssh")} aria-pressed={kind === "ssh"} onClick={() => setKind("ssh")}>
              SSH
            </button>
          )}
        </div>
      </div>
      <div className="flex items-stretch overflow-hidden rounded-md border border-line bg-canvas focus-within:border-accent-emphasis">
        <input
          readOnly
          aria-label={t.address}
          value={url}
          className="min-w-0 flex-1 bg-canvas px-2 py-1.5 font-mono text-xs outline-none"
          onFocus={(e) => e.currentTarget.select()}
        />
        <IconButton
          label={copied ? t.copied : t.copy}
          icon={copied ? <CheckIcon className="text-success" /> : <CopyIcon />}
          variant="secondary"
          className="rounded-none border-0 border-l border-line"
          onClick={() => {
            void navigator.clipboard?.writeText(url).then(() => setCopied(true));
          }}
        />
      </div>
      <p className="text-xs text-muted">
        {kind === "https" ? (
          fill(t.httpsHint, { link: <TextLink href="/settings/security#bilgisayar">{t.httpsLink}</TextLink> })
        ) : (
          fill(t.sshHint, { link: <TextLink href="/settings/ssh-keys">{t.sshLink}</TextLink> })
        )}
      </p>
    </section>
  );
}

/** First steps for an empty repository. */
export function EmptyRepoHelp({ repo }: { repo: Repository }) {
  const t = useMessages().code.clone;
  const url = repo.cloneUrls.ssh ?? repo.cloneUrls.https;
  return (
    <section className="flex flex-col gap-5 rounded-md border border-line bg-canvas p-5 text-sm" aria-label={t.quickStart}>
      <div>
        <h3 className="text-base font-semibold">{t.quickStart}</h3>
        <p className="mt-1 text-muted">{t.emptyIntro}</p>
        {canWrite(repo) && (
          <p className="mt-3 flex flex-wrap gap-2">
            <LinkButton href={newFileHref(repo.fullName, repo.defaultBranch)} size="sm" leading={<FileIcon />}>
              {t.newFile}
            </LinkButton>
            <LinkButton href={uploadHref(repo.fullName, repo.defaultBranch)} size="sm" leading={<UploadIcon />}>
              {t.upload}
            </LinkButton>
          </p>
        )}
      </div>
      <div className="rounded-md border border-line bg-subtle p-3">
        <CloneBox repo={repo} />
      </div>
      <div>
        <p className="font-semibold">{t.createNew}</p>
        <pre className="mt-1.5 overflow-x-auto rounded-md border border-line bg-subtle p-3 font-mono text-xs leading-relaxed">
          {`echo "# ${repo.slug}" >> README.md\ngit init -b ${repo.defaultBranch}\ngit add README.md\ngit commit -m "${t.firstCommit}"\ngit remote add origin ${url}\ngit push -u origin ${repo.defaultBranch}`}
        </pre>
      </div>
      <div>
        <p className="font-semibold">{t.pushExisting}</p>
        <pre className="mt-1.5 overflow-x-auto rounded-md border border-line bg-subtle p-3 font-mono text-xs leading-relaxed">
          {`git remote add origin ${url}\ngit push -u origin ${repo.defaultBranch}`}
        </pre>
      </div>
    </section>
  );
}

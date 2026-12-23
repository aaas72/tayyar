"use client";

import type { Repository } from "@tayyar/shared";
import Link from "next/link";
import { ArchiveIcon, GlobeIcon, LockIcon, PlusIcon, ProjectIcon, RepoIcon } from "@/components/icons";
import { TemplateLabel, templateHref } from "@/components/template-label";
import { Label, LinkButton, UnderlineNav } from "@/components/ui";
import { useMessages } from "@/i18n";
import { menuKey, repoSections, usePublishRepo, type RepoTab } from "@/lib/repo-nav";
import { repoHref } from "@/lib/repo";

export { canManage, type RepoTab } from "@/lib/repo-nav";

/**
 * Repository title, labels and description (ADR-045 §2). The sections live in
 * the app's left menu; on narrow screens, where that menu is a drawer, they
 * also show here as tabs that scroll sideways (§3).
 */
export function RepoHeader({ repo, active }: { repo: Repository; active: RepoTab }) {
  usePublishRepo(repo, active);
  const m = useMessages();
  return (
    <header className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted">{repo.namespaceKind === "PROJECT" ? <ProjectIcon size={20} /> : <RepoIcon size={20} />}</span>
        <h2 className="flex min-w-0 flex-wrap items-center gap-1 text-xl">
          {repo.namespaceKind === "PROJECT" ? (
            <Link href={`/projects/${repo.namespace}`} className="text-muted hover:text-accent hover:underline">
              {repo.namespace}
            </Link>
          ) : (
            <span className="text-muted">{repo.namespace}</span>
          )}
          <span className="text-muted">/</span>
          <Link href={repoHref(repo.fullName)} className="font-semibold tracking-tight text-fg hover:text-accent hover:underline">
            {repo.slug}
          </Link>
        </h2>
        <Label icon={<LockIcon size={12} />}>{m.code.repo.private}</Label>
        <TemplateLabel scope={repo.templateScope} />
        {repo.isArchived && (
          <Label tone="attention" icon={<ArchiveIcon size={12} />}>
            {m.code.repo.archivedReadOnly}
          </Label>
        )}
        {/* ADR-065 §8: GitHub's "Use this template", for a template with files. */}
        {repo.templateScope && !repo.isEmpty && (
          <LinkButton href={templateHref(repo.fullName)} variant="primary" size="sm" className="ml-auto" leading={<PlusIcon />}>
            {m.code.repo.useTemplate}
          </LinkButton>
        )}
      </div>
      {repo.description && <p className="text-sm text-muted">{repo.description}</p>}
      {/* ADR-066 §10: the live Pages site */}
      {repo.pagesUrl && (
        <p className="flex items-center gap-1.5 text-sm">
          <GlobeIcon className="text-muted" />
          <a href={repo.pagesUrl} target="_blank" rel="noopener noreferrer" className="font-mono text-accent hover:underline">
            {repo.pagesUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")}
          </a>
        </p>
      )}
      <div className="mt-1 border-b border-line lg:hidden">
        <UnderlineNav label={m.code.titles.repo} items={repoSections(repo, m)} active={menuKey(active)} />
      </div>
    </header>
  );
}

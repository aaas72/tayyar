"use client";

import { RepoIcon } from "@/components/icons";
import { RepoListCard } from "@/components/repo-list";
import { LinkButton } from "@/components/ui";
import { useRequireSession } from "@/lib/session";
import { useMessages } from "@/i18n";

export function ReposPage() {
  const m = useMessages().pages.repos;
  const info = useRequireSession();
  if (!info) return null;
  return (
    <RepoListCard
      title={m.yours}
      actions={
        <LinkButton href="/repos/new" variant="primary" size="sm" leading={<RepoIcon />}>
          {m.newRepo}
        </LinkButton>
      }
    />
  );
}

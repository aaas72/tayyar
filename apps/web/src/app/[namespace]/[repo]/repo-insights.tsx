"use client";

import type { RepoContributors, RepoLanguages } from "@tayyar/shared";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Avatar, Counter } from "@/components/ui";
import { useLocale, useMessages } from "@/i18n";
import { api } from "@/lib/api";
import { repoApi } from "@/lib/repo";

/** Avatars shown before "+N more". */
const AVATARS_SHOWN = 14;

/**
 * Languages of the default branch (ADR-079): a bar and a list, like GitHub.
 * The colours are SVG fills, so no inline style is needed (CSP, ADR-037).
 */
export function RepoLanguagesSection({ fullName }: { fullName: string }) {
  const m = useMessages();
  const t = m.code.home;
  const { tag } = useLocale();
  const [data, setData] = useState<RepoLanguages | null>(null);
  useEffect(() => {
    api<RepoLanguages>(`${repoApi(fullName)}/languages`).then(setData, () => setData(null));
  }, [fullName]);
  if (!data || data.languages.length === 0) return null;
  const starts = data.languages.map((_, i) => data.languages.slice(0, i).reduce((sum, l) => sum + l.percent, 0));
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-4 text-sm" aria-label={t.languages}>
      <h3 className="font-semibold">{t.languages}</h3>
      <svg viewBox="0 0 100 2" preserveAspectRatio="none" className="h-2 w-full overflow-hidden rounded-full" aria-hidden data-testid="language-bar">
        {data.languages.map((l, i) => (
          <rect key={l.name} x={starts[i]} y={0} width={l.percent} height={2} fill={l.color} />
        ))}
      </svg>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {data.languages.map((l) => (
          <li key={l.name} className="flex items-center gap-1.5 text-xs">
            <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden>
              <circle cx="4" cy="4" r="4" fill={l.color} />
            </svg>
            {/* the bucket of the rest comes as `other: true` (ADR-084); the API names it neutrally */}
            <span className="font-semibold text-fg">{"other" in l && l.other === true ? m.server.otherLanguage : l.name}</span>
            <span className="text-muted">{t.percent(l.percent.toLocaleString(tag))}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Authors of the default branch's commits (ADR-079). A commit e-mail that
 * belongs to an account links to its profile; others show the commit name.
 */
export function RepoContributorsSection({ fullName }: { fullName: string }) {
  const t = useMessages().code.home;
  const [data, setData] = useState<RepoContributors | null>(null);
  useEffect(() => {
    api<RepoContributors>(`${repoApi(fullName)}/contributors`).then(setData, () => setData(null));
  }, [fullName]);
  if (!data || data.total === 0) return null;
  const shown = data.contributors.slice(0, AVATARS_SHOWN);
  const more = data.total - shown.length;
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-4 text-sm" aria-label={t.contributors}>
      <h3 className="flex items-center gap-1.5 font-semibold">
        {t.contributors} <Counter>{data.total}</Counter>
      </h3>
      <ul className="flex flex-wrap gap-1.5">
        {shown.map((c) => {
          const label = t.contributorLabel(c.user?.displayName ?? c.name, c.commits);
          const avatar = <Avatar name={c.user?.displayName ?? c.name} size={32} />;
          return (
            <li key={`${c.user?.username ?? ""}|${c.name}`}>
              {c.user ? (
                <Link href={`/${c.user.username}`} title={label} aria-label={label} className="block rounded-full hover:opacity-80">
                  {avatar}
                </Link>
              ) : (
                <span title={label} aria-label={label} role="img" className="block">
                  {avatar}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {more > 0 && <p className="text-xs text-muted">{t.more(more)}</p>}
      {data.truncated && <p className="text-xs text-muted">{t.countsTruncated}</p>}
    </section>
  );
}

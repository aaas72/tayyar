"use client";

import { ageTone, type Blame } from "@tayyar/shared";
import Link from "next/link";
import { RelativeTime } from "@/components/ui";
import { useMessages } from "@/i18n";
import { blameHref, commitHref, shortOid } from "@/lib/repo";
import { useLineTarget } from "@/lib/use-line-target";

/**
 * Age stripe: newest strongest (ADR-069 §6). --heat-0 is the calendar's "nothing" colour, almost the
 * page background, so the oldest tone is a faint --heat-1 instead. Whole class names, so Tailwind keeps them.
 */
const TONE = ["bg-heat-1/50", "bg-heat-1", "bg-heat-2", "bg-heat-3", "bg-heat-4"] as const;

interface Block {
  start: number;
  count: number;
  commit: string;
  originalStart: number;
}

/** Ranges of one commit that follow each other are one block on screen. */
export function blameBlocks(blame: Blame): Block[] {
  const blocks: Block[] = [];
  for (const r of blame.ranges) {
    const last = blocks.at(-1);
    if (last && last.commit === r.commit && last.start + last.count === r.start) last.count += r.count;
    else blocks.push({ ...r });
  }
  return blocks;
}

/**
 * Blame view (ADR-069): every block of lines with the commit that last changed
 * it on the left (date, author, subject, short id), an age stripe, a link to
 * the blame before that commit, then the lines with #L anchors.
 */
export function BlameLines({ fullName, blame }: { fullName: string; blame: Blame }) {
  const target = useLineTarget();
  const t = useMessages().code.blob;
  const times = Object.values(blame.commits).map((c) => c.authorTime);
  const oldest = Math.min(...times);
  const newest = Math.max(...times);
  return (
    <table className="w-full font-mono text-xs leading-5" data-testid="blame">
      {blameBlocks(blame).map((block) => {
        const c = blame.commits[block.commit];
        if (!c) return null;
        const previous = c.previous;
        return (
          <tbody key={block.start} className="border-t border-line first:border-t-0" data-commit={block.commit}>
            {Array.from({ length: block.count }, (_, k) => {
              const n = block.start + k;
              return (
                <tr key={n} id={`L${n}`} aria-current={target === n ? "location" : undefined} className={target === n ? "bg-attention-subtle" : "hover:bg-attention-subtle/60"}>
                  {k === 0 && (
                    <td rowSpan={block.count} className="border-r border-line bg-subtle px-2 align-top font-sans">
                      <div className="flex w-40 items-center gap-2 sm:w-72 md:w-96">
                        <span className="w-24 shrink-0 truncate text-muted">
                          <RelativeTime value={new Date(c.authorTime * 1000).toISOString()} />
                        </span>
                        <span className="hidden max-w-28 shrink-0 truncate md:inline" title={c.author}>
                          {c.author}
                        </span>
                        <Link href={commitHref(fullName, block.commit)} className="min-w-0 flex-1 truncate hover:text-accent hover:underline" title={c.summary}>
                          {c.summary}
                        </Link>
                        <Link href={commitHref(fullName, block.commit)} className="hidden shrink-0 font-mono text-muted hover:text-accent hover:underline sm:inline">
                          {shortOid(block.commit)}
                        </Link>
                      </div>
                    </td>
                  )}
                  {k === 0 && (
                    <td rowSpan={block.count} className="w-6 px-0 text-center align-top">
                      {previous && (
                        <Link
                          href={`${blameHref(fullName, previous.oid, previous.path)}#L${block.originalStart}`}
                          className="block text-muted hover:text-accent"
                          aria-label={t.previousBlame(shortOid(block.commit))}
                          title={t.previousBlameTitle}
                        >
                          ↺
                        </Link>
                      )}
                    </td>
                  )}
                  {k === 0 && <td rowSpan={block.count} className={`w-1 p-0 ${TONE[ageTone(c.authorTime, oldest, newest)]}`} data-tone={ageTone(c.authorTime, oldest, newest)} />}
                  <td className="w-12 select-none px-3 text-right align-top text-muted">{n}</td>
                  <td className="whitespace-pre px-3">{blame.lines[n - 1]}</td>
                </tr>
              );
            })}
          </tbody>
        );
      })}
    </table>
  );
}

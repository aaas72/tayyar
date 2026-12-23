"use client";

import { LOCALES, type Locale } from "@tayyar/shared";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { PageHeader, WideShell, inputClass } from "@/components/ui";
import { useLocale, useMessages } from "@/i18n";
import { GUIDES, type HelpContext, type HelpGuide, type HelpSection } from "@/lib/help";
import { useRequireSession } from "@/lib/session";

type Topic = HelpSection & { group: string };
const topics = (guide: HelpGuide): Topic[] => guide.groups.flatMap((g) => g.sections.map((s) => ({ ...s, group: g.title })));
/** Every guide's topics in reading order, by language. */
const TOPICS = Object.fromEntries(LOCALES.map((l) => [l, topics(GUIDES[l])])) as Record<Locale, Topic[]>;

const subscribeHash = (onChange: () => void) => {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
};
const readHash = () => window.location.hash.slice(1);

/**
 * `/help`: the user guide. One topic at a time (`/help#<id>`), chosen from
 * the list on the left or the first page; a search box filters the topics by
 * their text. The examples use the address the person is looking at and their
 * own username, so commands can be copied as they are. The guide and the
 * page's texts follow the interface language (ADR-084).
 */
export function HelpView() {
  const info = useRequireSession();
  const m = useMessages().help;
  const { locale, tag } = useLocale();
  const { groups, quickStart } = GUIDES[locale];
  const sections = TOPICS[locale];
  const hash = useSyncExternalStore(subscribeHash, readHash, () => "");
  const [query, setQuery] = useState("");
  const top = useRef<HTMLDivElement>(null);
  const current = sections.find((s) => s.id === hash) ?? null;
  const username = info?.user.username ?? "";

  const context: HelpContext = useMemo(() => ({ origin: typeof window === "undefined" ? "" : window.location.origin, username }), [username]);
  const bodies = useMemo(() => new Map(sections.map((s) => [s.id, s.body(context)])), [sections, context]);
  // Language-aware lower case: in Turkish "İ" finds "i" and "I" finds "ı".
  const fold = (text: string) => text.toLocaleLowerCase(tag);
  const q = fold(query.trim());
  const matches = q ? sections.filter((s) => fold(`${s.title}\n${s.summary}\n${bodies.get(s.id) ?? ""}`).includes(q)) : null;

  // A new topic starts at its top (the page does not reload on a hash change).
  useEffect(() => {
    top.current?.scrollIntoView?.({ block: "start" });
  }, [hash]);

  if (!info) return null;
  const index = current ? sections.indexOf(current) : -1;
  const previous = index > 0 ? sections[index - 1] : null;
  const next = index >= 0 && index < sections.length - 1 ? sections[index + 1] : null;

  return (
    <WideShell>
      <div ref={top} className="scroll-mt-20" />
      <PageHeader title={m.pageTitle} description={m.description} />
      <div className="grid gap-8 lg:grid-cols-[220px_minmax(0,1fr)]">
        <nav aria-label={m.topics} className="lg:sticky lg:top-20 lg:self-start">
          <div className="relative mb-4">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="search"
              aria-label={m.search}
              placeholder={m.search}
              className={`${inputClass} pl-9`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <a
            href="#"
            aria-current={!current && !matches ? "page" : undefined}
            className={`mb-3 block rounded-md px-2 py-1 text-sm ${!current && !matches ? "bg-inset font-semibold text-fg" : "text-fg hover:bg-inset"}`}
          >
            {m.quickStart}
          </a>
          {groups.map((group) => {
            const shown = group.sections.filter((s) => !matches || matches.some((m) => m.id === s.id));
            if (shown.length === 0) return null;
            return (
              <div key={group.title} className="mb-4">
                <h2 className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">{group.title}</h2>
                <ul className="flex flex-col">
                  {shown.map((s) => {
                    const on = s.id === current?.id;
                    return (
                      <li key={s.id}>
                        <a
                          href={`#${s.id}`}
                          aria-current={on ? "page" : undefined}
                          onClick={() => setQuery("")}
                          className={`block rounded-md px-2 py-1 text-sm ${on ? "bg-inset font-semibold text-fg" : "text-fg hover:bg-inset"}`}
                        >
                          {s.title}
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
          {matches?.length === 0 && <p className="px-2 text-sm text-muted">{m.noMatch}</p>}
        </nav>

        <div className="min-w-0">
          {matches ? (
            <section aria-label={m.results} className="flex max-w-[1000px] flex-col gap-3">
              <h2 className="text-xl font-semibold">{m.resultsHeading(matches.length, query.trim())}</h2>
              {matches.length === 0 && <p className="text-sm text-muted">{m.tryAnother}</p>}
              <ul className="flex flex-col gap-2">
                {matches.map((s) => (
                  <li key={s.id}>
                    <TopicLink section={s} onChoose={() => setQuery("")} />
                  </li>
                ))}
              </ul>
            </section>
          ) : current ? (
            <article aria-labelledby="help-title" className="max-w-[1000px]">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted">{current.group}</p>
              <h2 id="help-title" className="mt-1 text-2xl font-semibold tracking-tight">
                {current.title}
              </h2>
              <p className="mt-2 border-b border-line-muted pb-4 text-base text-muted">{current.summary}</p>
              <div id={current.id} className="mt-5 leading-relaxed">
                <Markdown>{bodies.get(current.id) ?? ""}</Markdown>
              </div>
              <nav aria-label={m.previousNext} className="mt-10 grid gap-3 border-t border-line-muted pt-5 sm:grid-cols-2">
                {previous ? (
                  <a href={`#${previous.id}`} className="group flex items-center gap-2 rounded-md border border-line p-3 hover:border-accent-emphasis">
                    <ChevronLeftIcon className="text-muted" />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-xs text-muted">{m.previous}</span>
                      <span className="truncate font-semibold group-hover:text-accent">{previous.title}</span>
                    </span>
                  </a>
                ) : (
                  <span />
                )}
                {next && (
                  <a href={`#${next.id}`} className="group flex items-center justify-end gap-2 rounded-md border border-line p-3 text-right hover:border-accent-emphasis">
                    <span className="flex min-w-0 flex-col">
                      <span className="text-xs text-muted">{m.next}</span>
                      <span className="truncate font-semibold group-hover:text-accent">{next.title}</span>
                    </span>
                    <ChevronRightIcon className="text-muted" />
                  </a>
                )}
              </nav>
            </article>
          ) : (
            <div className="flex flex-col gap-8">
              <section aria-labelledby="quick-start-title" className="flex flex-col gap-3">
                <h2 id="quick-start-title" className="text-xl font-semibold">
                  {m.quickStart}
                </h2>
                <p className="text-sm text-muted">{m.quickStartIntro}</p>
                <ol className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  {quickStart.map((step, i) => (
                    <li key={step.id}>
                      <a href={`#${step.id}`} className="group flex h-full flex-col gap-1 rounded-md border border-line bg-canvas p-4 hover:border-accent-emphasis">
                        <span className="flex size-7 items-center justify-center rounded-full bg-brand-subtle text-sm font-semibold text-fg" aria-hidden>
                          {i + 1}
                        </span>
                        <span className="mt-1 font-semibold group-hover:text-accent">{step.title}</span>
                        <span className="text-sm text-muted">{step.text}</span>
                      </a>
                    </li>
                  ))}
                </ol>
              </section>
              {groups.map((group) => (
                <section key={group.title} aria-label={group.title} className="flex flex-col gap-3">
                  <h2 className="text-xl font-semibold">{group.title}</h2>
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {group.sections.map((s) => (
                      <li key={s.id}>
                        <TopicLink section={s} />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </WideShell>
  );
}

function TopicLink({ section, onChoose }: { section: HelpSection; onChoose?: () => void }) {
  return (
    <a href={`#${section.id}`} onClick={onChoose} className="group flex h-full flex-col gap-0.5 rounded-md border border-line bg-canvas px-4 py-3 hover:border-accent-emphasis">
      <span className="font-semibold group-hover:text-accent">{section.title}</span>
      <span className="text-sm text-muted">{section.summary}</span>
    </a>
  );
}

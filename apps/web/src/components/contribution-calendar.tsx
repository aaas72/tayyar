"use client";

import { LOCALE_TAGS, type ActivityDay, type Locale } from "@tayyar/shared";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useLocale, useMessages } from "@/i18n";
import { DICTIONARIES, currentLocale } from "@/i18n/dictionaries";

const LEVEL_CLASS = ["bg-heat-0", "bg-heat-1", "bg-heat-2", "bg-heat-3", "bg-heat-4"] as const;
/** Row labels, Monday first, every other day (ADR-047 §5). */
const WEEKDAY_ROWS = [0, null, 2, null, 4, null, 6] as const;
const DAY_MS = 86_400_000;

const dayLongFormats = new Map<Locale, Intl.DateTimeFormat>();
function dayLong(locale: Locale): Intl.DateTimeFormat {
  let f = dayLongFormats.get(locale);
  if (!f) {
    f = new Intl.DateTimeFormat(LOCALE_TAGS[locale], { timeZone: "UTC", day: "numeric", month: "long", year: "numeric", weekday: "long" });
    dayLongFormats.set(locale, f);
  }
  return f;
}

/** 0 for no contribution, then four steps up to the busiest day of the period. */
export function heatLevel(count: number, max: number): number {
  if (count <= 0 || max <= 0) return 0;
  return Math.min(4, Math.ceil((count / max) * 4));
}

export interface CalendarCell {
  date: string;
  count: number;
  level: number;
}

/** Weeks of the period (from is a Monday); the last week stops at `to`. */
export function calendarWeeks(from: string, to: string, days: ActivityDay[]): CalendarCell[][] {
  const counts = new Map(days.map((d) => [d.date, d.count]));
  const max = Math.max(0, ...days.map((d) => d.count));
  const weeks: CalendarCell[][] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`), i = 0; t <= end; t += DAY_MS, i++) {
    const date = new Date(t).toISOString().slice(0, 10);
    const count = counts.get(date) ?? 0;
    if (i % 7 === 0) weeks.push([]);
    weeks.at(-1)!.push({ date, count, level: heatLevel(count, max) });
  }
  return weeks;
}

/** Month name over the first week that holds the 1st of that month (and over the first week). */
export function monthLabels(weeks: CalendarCell[][], locale: Locale = currentLocale()): (string | null)[] {
  const month = DICTIONARIES[locale].ui.calendar.month;
  return weeks.map((week, i) => {
    const first = week.find((c) => c.date.endsWith("-01"));
    if (first) return month(Number(first.date.slice(5, 7)) - 1);
    return i === 0 ? month(Number(week[0]!.date.slice(5, 7)) - 1) : null;
  });
}

export function cellTitle(c: CalendarCell, locale: Locale = currentLocale()): string {
  const t = DICTIONARIES[locale].ui.calendar;
  return `${dayLong(locale).format(new Date(`${c.date}T00:00:00Z`))} · ${c.count > 0 ? t.contributions(c.count) : t.none}`;
}

/** Where the selection goes for a key; null for keys the calendar does not handle. */
export function moveSelection(key: string, index: number, length: number): number | null {
  const step: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 };
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  if (!(key in step)) return null;
  return Math.min(length - 1, Math.max(0, index + step[key]!));
}

/**
 * Contribution calendar (ADR-047 §5, §7): a column per week, a square per day,
 * filling the width of its box. One tab stop: arrow keys move the selected
 * day (a day sideways is a week), clicking selects one; the selected day's
 * date and count are written below and announced. Narrow screens scroll
 * sideways with the newest weeks in view.
 */
export function ContributionCalendar({ from, to, days, total }: { from: string; to: string; days: ActivityDay[]; total: number }) {
  const t = useMessages().ui.calendar;
  const { locale } = useLocale();
  const weeks = calendarWeeks(from, to, days);
  const cells = weeks.flat();
  const months = monthLabels(weeks, locale);
  const [beforeTotal, afterTotal] = t.total.split("{total}");
  const [selected, setSelected] = useState(to);
  const current = cells.find((c) => c.date === selected) ?? cells.at(-1)!;
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [from, to]);

  const select = (date: string) => {
    setSelected(date);
    scroller.current?.querySelector<HTMLElement>(`[data-date="${date}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const next = moveSelection(e.key, cells.indexOf(current), cells.length);
    if (next === null) return;
    e.preventDefault();
    select(cells[next]!.date);
  };
  const onClick = (e: MouseEvent) => {
    const date = (e.target as HTMLElement).dataset.date;
    if (date) select(date);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="contrib-title" className="text-base font-normal text-muted">
          {beforeTotal}
          <span className="mr-1 text-2xl font-bold tracking-tight text-fg">{total}</span>
          {afterTotal}
        </h2>
        <p className="text-xs text-muted">{t.readable}</p>
      </div>

      <div ref={scroller} className="-mx-1 overflow-x-auto px-1 py-1">
        <div
          role="group"
          tabIndex={0}
          aria-labelledby="contrib-title"
          aria-describedby="contrib-help"
          onKeyDown={onKeyDown}
          className="grid min-w-[720px] grid-cols-[2.5rem_minmax(0,1fr)] gap-y-1.5 rounded-md text-[11px] text-muted outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
        >
          <span id="contrib-help" className="sr-only">
            {t.help}
          </span>
          {/* Weekday labels stay in view while narrow screens scroll the weeks. */}
          <span aria-hidden className="sticky left-0 z-10 bg-canvas" />
          <div aria-hidden className="grid grid-cols-[repeat(53,minmax(0,1fr))] gap-x-[3px]">
            {months.map((m, i) => (
              <span key={i} className={`whitespace-nowrap ${i >= months.length - 2 ? "justify-self-end" : ""}`}>
                {m}
              </span>
            ))}
          </div>
          <div aria-hidden className="sticky left-0 z-10 grid grid-rows-7 gap-y-[3px] bg-canvas pr-2">
            {WEEKDAY_ROWS.map((d, i) => (
              <span key={i} className="flex items-center">
                {d === null ? "" : t.weekday(d)}
              </span>
            ))}
          </div>
          {/* Clicks are a mouse shortcut for the arrow keys on the group above. */}
          <div aria-hidden onClick={onClick} className="grid grid-flow-col grid-cols-[repeat(53,minmax(0,1fr))] grid-rows-7 gap-[3px]">
            {cells.map((c) => (
              <span
                key={c.date}
                title={cellTitle(c, locale)}
                data-date={c.date}
                data-level={c.level}
                className={`aspect-square cursor-pointer rounded-[3px] ${LEVEL_CLASS[c.level]} ${
                  c.date === current.date ? "outline-2 outline-offset-1 outline-brand" : c.date === to ? "outline-2 outline-offset-1 outline-fg" : ""
                }`}
              />
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <p role="status" className="rounded-full bg-brand-subtle px-3 py-1 font-semibold text-fg">
          {cellTitle(current, locale)}
        </p>
        <div aria-hidden className="flex items-center gap-1 text-muted">
          <span className="mr-1">{t.less}</span>
          {LEVEL_CLASS.map((cls) => (
            <span key={cls} className={`size-3 rounded-[3px] ${cls}`} />
          ))}
          <span className="ml-1">{t.more}</span>
        </div>
      </div>
    </div>
  );
}

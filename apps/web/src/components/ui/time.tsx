"use client";

import { LOCALE_TAGS, type Locale } from "@tayyar/shared";
import { useLocale } from "@/i18n";
import { DICTIONARIES, currentLocale } from "@/i18n/dictionaries";

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** One formatter pair per language, made on first use. */
const formatters = new Map<Locale, { relative: Intl.RelativeTimeFormat; absolute: Intl.DateTimeFormat }>();
function formattersFor(locale: Locale) {
  let f = formatters.get(locale);
  if (!f) {
    const tag = LOCALE_TAGS[locale];
    f = { relative: new Intl.RelativeTimeFormat(tag, { numeric: "auto" }), absolute: new Intl.DateTimeFormat(tag, { dateStyle: "long", timeStyle: "short" }) };
    formatters.set(locale, f);
  }
  return f;
}

/** "3 gün önce" / "3 days ago" style text for a timestamp; `now` is injectable for tests. */
export function relativeTime(iso: string, now: number = Date.now(), locale: Locale = currentLocale()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return formattersFor(locale).relative.format(Math.trunc(seconds / size), unit);
  }
  return DICTIONARIES[locale].ui.time.justNow;
}

/** Relative time; the full date is the tooltip and the machine-readable value. */
export function RelativeTime({ value, now }: { value: string; now?: number }) {
  const { locale } = useLocale();
  return (
    <time dateTime={value} title={formattersFor(locale).absolute.format(new Date(value))}>
      {relativeTime(value, now, locale)}
    </time>
  );
}

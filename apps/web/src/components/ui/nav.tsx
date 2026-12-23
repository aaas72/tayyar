"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/icons";
import { useMessages } from "@/i18n";
import { Button } from "./button";

export type NavItem = { key: string; href: string; label: string; icon?: ReactNode; counter?: ReactNode };

/** Tabs that are links (repo sections): underline on the current one. */
export function UnderlineNav({ label, items, active, className = "" }: { label: string; items: NavItem[]; active: string; className?: string }) {
  return (
    <nav aria-label={label} className={`-mb-px flex gap-1 overflow-x-auto ${className}`}>
      {items.map((item) => {
        const on = item.key === active;
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={on ? "page" : undefined}
            className={`flex shrink-0 items-center gap-2 border-b-2 px-2 pb-2.5 pt-1 text-sm ${
              on ? "border-brand font-semibold text-fg" : "border-transparent text-muted hover:border-line hover:text-fg"
            }`}
          >
            {item.icon && <span className="text-muted">{item.icon}</span>}
            <span>{item.label}</span>
            {item.counter}
          </Link>
        );
      })}
    </nav>
  );
}


/** a / b / c, the last part is the current page. */
export function Breadcrumb({ parts }: { parts: { label: ReactNode; href?: string }[] }) {
  const m = useMessages();
  return (
    <nav aria-label={m.ui.breadcrumb} className="min-w-0">
      <ol className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
        {parts.map((p, i) => (
          <li key={i} className="flex min-w-0 items-center gap-1">
            {i > 0 && <span className="text-muted">/</span>}
            {p.href && i < parts.length - 1 ? (
              <Link href={p.href} className="truncate text-accent hover:underline">
                {p.label}
              </Link>
            ) : (
              <span className="truncate font-semibold" aria-current={i === parts.length - 1 ? "page" : undefined}>
                {p.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** Previous / next with the page position. */
export function Pagination({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  const m = useMessages();
  if (pages <= 1) return null;
  return (
    <nav aria-label={m.ui.pagination.label} className="flex items-center justify-center gap-3 text-sm">
      <Button type="button" variant="invisible" disabled={page <= 1} onClick={() => onPage(page - 1)} leading={<ChevronLeftIcon />}>
        {m.ui.pagination.previous}
      </Button>
      <span className="text-muted">
        {page} / {pages}
      </span>
      <Button type="button" variant="invisible" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        {m.ui.pagination.next}
        <ChevronRightIcon />
      </Button>
    </nav>
  );
}

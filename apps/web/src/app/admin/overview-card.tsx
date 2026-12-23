import type { ReactNode } from "react";
import type { RunTone } from "@/lib/maintenance";

export type Tone = RunTone | "accent";
const TOP: Record<Tone, string> = {
  success: "border-t-success-emphasis",
  attention: "border-t-attention",
  danger: "border-t-danger-emphasis",
  neutral: "border-t-line",
  accent: "border-t-accent",
};
/** One card of the admin overview (layout A "Kartlar", 2026-12-07); the colour bar on top is its state. */
export function OverviewCard({ title, tone, badge, children, footer }: { title: string; tone: Tone; badge?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <section className={`flex flex-col gap-3 rounded-md border border-t-4 border-line bg-canvas p-4 ${TOP[tone]}`} aria-label={title}>
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {badge}
      </header>
      {children}
      {footer && <footer className="mt-auto flex flex-wrap gap-2 pt-1">{footer}</footer>}
    </section>
  );
}


/** Term and value rows of a card. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
      {rows.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-muted">{term}</dt>
          <dd className="min-w-0 break-words text-right tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

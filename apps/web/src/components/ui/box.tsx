import type { HTMLAttributes, ReactNode } from "react";

/** A bordered container: optional header strip, rows or a padded body. */
export function Box({ className = "", children, ...rest }: HTMLAttributes<HTMLElement> & { children: ReactNode }) {
  return (
    <section className={`overflow-hidden rounded-md border border-line bg-canvas ${className}`} {...rest}>
      {children}
    </section>
  );
}

export function BoxHeader({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`flex min-h-11 flex-wrap items-center gap-2 border-b border-line bg-subtle px-4 py-2 text-sm ${className}`}>{children}</div>;
}

export function BoxBody({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`p-4 ${className}`}>{children}</div>;
}

/** Rows separated by hairlines; each <li> is one row. */
export function BoxList({ children, className = "", ...rest }: HTMLAttributes<HTMLUListElement> & { children: ReactNode }) {
  return (
    <ul className={`divide-y divide-line-muted ${className}`} {...rest}>
      {children}
    </ul>
  );
}

export const boxRowClass = "flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-subtle/60";

/** A titled panel: the settings and form building block. */
export function Card({
  title,
  children,
  description,
  actions,
  tone = "default",
}: {
  title: string;
  children: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  tone?: "default" | "danger";
}) {
  return (
    <section className={`rounded-md border bg-canvas ${tone === "danger" ? "border-danger-emphasis/60" : "border-line"}`}>
      <div className={`flex flex-wrap items-start justify-between gap-2 border-b px-4 py-3 ${tone === "danger" ? "border-danger-emphasis/40" : "border-line-muted"}`}>
        <div className="min-w-0">
          <h2 className={`text-base font-semibold ${tone === "danger" ? "text-danger" : ""}`}>{title}</h2>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </div>
        {actions}
      </div>
      <div className="flex flex-col gap-4 p-4 [&>a]:self-start [&>button]:self-start [&_form.flex-col>button]:self-start">{children}</div>
    </section>
  );
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      {icon && <span className="text-muted">{icon}</span>}
      <p className="text-base font-semibold">{title}</p>
      {children && <div className="max-w-md text-sm text-muted">{children}</div>}
    </div>
  );
}

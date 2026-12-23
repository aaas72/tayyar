import { LogoIcon } from "@/components/icons";
import { LanguageSwitch } from "@/i18n/language-switch";
import type { ReactNode } from "react";

/** Narrow page (forms, auth). */
export function PageShell({ title, description, actions, children }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8 sm:px-6">
      <PageHeader title={title} description={description} actions={actions} />
      {children}
    </main>
  );
}

/** Wide page (lists, repository pages, administration). */
export function WideShell({ children, className = "", width = "max-w-[1600px]" }: { children: ReactNode; className?: string; width?: string }) {
  return <main className={`mx-auto flex w-full ${width} flex-1 flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8 ${className}`}>{children}</main>;
}

export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line-muted pb-4">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}


/** Sign-in style pages: logo, heading and the form in a panel (ADR-041 §5). */
export function AuthShell({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-[360px] flex-1 flex-col justify-center gap-5 px-4 py-16">
      <div className="flex flex-col items-center gap-4 text-center">
        <LogoIcon size={48} className="text-brand" />
        <h1 className="text-2xl font-light tracking-tight">{title}</h1>
      </div>
      <div className="rounded-md border border-line bg-subtle p-5">{children}</div>
      <LanguageSwitch compact />
    </main>
  );
}

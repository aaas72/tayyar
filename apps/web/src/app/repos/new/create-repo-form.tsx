"use client";

import {
  GITIGNORE_TEMPLATE_LABELS,
  GitignoreTemplateSchema,
  NAMESPACE_PATHS,
  REPO_PATHS,
  type CreatableNamespace,
  type RepoTemplate,
  type Repository,
} from "@tayyar/shared";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Card, Field, SelectField, inputClass } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { repoHref } from "@/lib/repo";
import { useRequireSession } from "@/lib/session";
import { useMessages } from "@/i18n";
import { fill } from "@/i18n/fill";

/**
 * New repository (ADR-039 §1, §6): in the caller's personal namespace or a
 * project where they are MAINTAINER or OWNER. Only those are offered; the
 * API checks again. ADR-065 §8: optionally from a template (preselected by
 * ?template=), otherwise with a README and/or a starter .gitignore.
 */
export function CreateRepoForm() {
  const m = useMessages().pages.newRepo;
  const info = useRequireSession();
  const router = useRouter();
  const search = useSearchParams();
  const preselect = search.get("namespace");
  const wantedTemplate = search.get("template")?.toLowerCase() ?? "";
  const [namespaces, setNamespaces] = useState<CreatableNamespace[] | null>(null);
  const [templates, setTemplates] = useState<RepoTemplate[] | null>(null);
  const [template, setTemplate] = useState(wantedTemplate);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!info) return;
    api<CreatableNamespace[]>(NAMESPACE_PATHS.creatable).then(setNamespaces, (err) => setError(messageFor(err)));
    api<RepoTemplate[]>(REPO_PATHS.templates).then(setTemplates, () => setTemplates([]));
  }, [info]);

  if (!info) return null;
  const usable = templates ?? [];
  const chosen = usable.find((t) => t.fullName === template) ?? null;
  const company = usable.filter((t) => t.scope === "EVERYONE");
  const own = usable.filter((t) => t.scope === "MEMBERS");
  const missingTemplate = templates !== null && wantedTemplate !== "" && template === wantedTemplate && chosen === null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    setBusy(true);
    setError(null);
    try {
      const repo = await api<Repository>(`${REPO_PATHS.repos}/${encodeURIComponent(text("namespace"))}`, {
        method: "POST",
        body: {
          slug: text("slug"),
          ...(text("description") ? { description: text("description") } : {}),
          ...(text("defaultBranch") ? { defaultBranch: text("defaultBranch") } : {}),
          ...(chosen
            ? { template: chosen.fullName }
            : { initReadme: form.get("initReadme") === "on", ...(text("gitignore") ? { gitignore: text("gitignore") } : {}) }),
        },
      });
      router.push(repoHref(repo.fullName));
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Card title={m.card}>
      {error && <Alert>{error}</Alert>}
      {namespaces && (
        <form onSubmit={submit} className="flex flex-col gap-3" aria-label={m.form}>
          {usable.length > 0 && (
            <SelectField
              label={m.template}
              name="template"
              value={chosen ? chosen.fullName : ""}
              onChange={(e) => setTemplate(e.target.value)}
              className="w-auto"
              hint={m.templateHint}
            >
              <option value="">{m.noTemplate}</option>
              {company.length > 0 && (
                <optgroup label={m.companyTemplates}>
                  {company.map((t) => (
                    <option key={t.fullName} value={t.fullName}>
                      {t.fullName}
                      {t.description ? ` · ${t.description}` : ""}
                    </option>
                  ))}
                </optgroup>
              )}
              {own.length > 0 && (
                <optgroup label={m.ownTemplates}>
                  {own.map((t) => (
                    <option key={t.fullName} value={t.fullName}>
                      {t.fullName}
                      {t.description ? ` · ${t.description}` : ""}
                    </option>
                  ))}
                </optgroup>
              )}
            </SelectField>
          )}
          {missingTemplate && <Alert>{m.missingTemplate(wantedTemplate)}</Alert>}
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{m.owner}</span>
            <select
              name="namespace"
              defaultValue={namespaces.some((n) => n.path === preselect) ? (preselect as string) : namespaces[0]?.path}
              className={`${inputClass} w-auto`}
            >
              {namespaces.map((n) => (
                <option key={n.path} value={n.path}>
                  {n.path} ({n.kind === "USER" ? m.personal : m.projectNamespace(n.name)})
                </option>
              ))}
            </select>
          </label>
          <Field
            label={m.name}
            name="slug"
            required
            maxLength={100}
            hint={m.nameHint}
          />
          <Field label={m.description} name="description" maxLength={1000} hint={m.descriptionHint} />
          {chosen ? (
            <p className="rounded-md border border-line bg-subtle px-3 py-2 text-sm text-muted" data-testid="template-note">
              {fill(m.templateNote, {
                template: <span className="font-medium text-fg">{chosen.fullName}</span>,
                branch: <code className="font-mono">{chosen.defaultBranch}</code>,
              })}
            </p>
          ) : (
            <fieldset className="flex flex-col gap-3">
              <legend className="sr-only">{m.starterFiles}</legend>
              {/* ADR-062: on by default, so the new repository opens with a page instead of git commands. */}
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="initReadme" defaultChecked />
                {m.initReadme}
              </label>
              <SelectField
                label=".gitignore"
                name="gitignore"
                defaultValue=""
                className="w-auto"
                hint={m.gitignoreHint}
              >
                <option value="">{m.noGitignore}</option>
                {GitignoreTemplateSchema.options.map((g) => (
                  <option key={g} value={g}>
                    {GITIGNORE_TEMPLATE_LABELS[g]}
                  </option>
                ))}
              </SelectField>
            </fieldset>
          )}
          <details className="text-sm">
            <summary className="cursor-pointer text-muted hover:text-fg">{m.advanced}</summary>
            <div className="mt-3">
              <Field label={m.defaultBranch} name="defaultBranch" defaultValue="main" maxLength={255} />
            </div>
          </details>
          <Button type="submit" disabled={busy}>
            {m.create}
          </Button>
        </form>
      )}
    </Card>
  );
}

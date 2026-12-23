"use client";

import { type PagesBuild, type PagesInfo, type PutPagesRequest, type Repository } from "@tayyar/shared";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { GlobeIcon } from "@/components/icons";
import { Alert, Button, Card, Checkbox, Field, Label, RelativeTime, inputClass } from "@/components/ui";
import { api } from "@/lib/api";
import { PagesStateIcon, adminPagesApi, formatBytes, pagesApi, pagesMessage, pending } from "@/lib/pages";
import { paramsOf, serverText } from "@/lib/server-text";
import { useMessages } from "@/i18n";

const POLL_MS = 3000;

/**
 * Pages settings (ADR-066 §3, §6, §10): turning the site on, its source,
 * who sees it, previews, SPA; the recent builds with rollback. A system
 * ADMIN who does not manage the repository only sees the state and may
 * stop or restart the site with a reason.
 */
export function PagesSettings({ repo, branches, isAdmin }: { repo: Repository; branches: string[]; isAdmin: boolean }) {
  const base = pagesApi(repo.fullName);
  const [info, setInfo] = useState<PagesInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useMessages().settings.pages;

  const load = useCallback(() => {
    api<PagesInfo>(base).then(setInfo, (err) => setError(pagesMessage(err)));
  }, [base]);
  useEffect(load, [load]);

  // a build in the queue: look again shortly
  const waiting = info?.builds.some((b) => pending(b.state)) ?? false;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(load, POLL_MS);
    return () => clearTimeout(timer);
  }, [waiting, info, load]);

  async function run(action: () => Promise<PagesInfo | void>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await action();
      if (next) setInfo(next);
      else load();
      setNotice(done);
    } catch (err) {
      setError(pagesMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!info) {
    return (
      <Card title={t.title}>
        {error ? <Alert>{error}</Alert> : <p className="text-sm text-muted">{t.loading}</p>}
      </Card>
    );
  }

  const description = t.description;
  if (!info.configured) {
    return (
      <Card title={t.title} description={description}>
        <p className="text-sm text-muted">{t.notConfigured}</p>
      </Card>
    );
  }

  const { site } = info;
  const manage = info.canManage && !repo.isArchived;

  function save(body: PutPagesRequest, done: string) {
    const widening = body.visibility === "internal" && site?.visibility !== "internal";
    if (
      widening &&
      !window.confirm(t.confirmInternal)
    )
      return;
    void run(() => api<PagesInfo>(base, { method: "PUT", body }), done);
  }

  function remove() {
    if (!window.confirm(t.confirmDisable)) return;
    void run(() => api(base, { method: "DELETE" }).then(() => undefined), t.disabled);
  }

  function activate(build: PagesBuild) {
    if (!window.confirm(t.confirmActivate(build.sha.slice(0, 7)))) return;
    void run(() => api<PagesInfo>(`${base}/builds/${build.id}/activate`, { method: "POST" }), t.activated(build.sha.slice(0, 7)));
  }

  function adminSet(enabled: boolean) {
    const reason = window.prompt(enabled ? t.reopenReason : t.stopReason);
    if (reason === null) return;
    void run(
      () => api(adminPagesApi(repo.fullName), { method: "PUT", body: { enabled, reason } }).then(() => undefined),
      enabled ? t.reopened : t.stopped,
    );
  }

  return (
    <Card title={t.title} description={description}>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {site?.suspended && (
        <Alert kind="warning">
          {t.suspended(site.suspended.reason)}
        </Alert>
      )}
      {site && <LiveStatus info={info} />}
      {!site && !manage && <p className="text-sm text-muted">{t.off}</p>}
      {manage && <SettingsForm site={site} repo={repo} branches={branches} busy={busy} onSave={save} />}
      {site && info.builds.length > 0 && <Builds info={info} manage={manage && !site.suspended} busy={busy} onActivate={activate} />}
      {site && manage && (
        <div className="flex flex-wrap gap-2 border-t border-line-muted pt-4">
          {site.source === "branch" && !site.suspended && (
            <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void run(() => api<PagesInfo>(`${base}/builds`, { method: "POST" }), t.rebuildQueued)}>
              {t.rebuild}
            </Button>
          )}
          <Button type="button" variant="outline-danger" size="sm" disabled={busy} onClick={remove}>
            {t.disable}
          </Button>
        </div>
      )}
      {site && isAdmin && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line-muted pt-4 text-sm">
          <span className="text-muted">{t.systemAdmin}</span>
          <Button type="button" variant={site.suspended ? "secondary" : "outline-danger"} size="sm" disabled={busy} onClick={() => adminSet(Boolean(site.suspended))}>
            {site.suspended ? t.reopen : t.stop}
          </Button>
        </div>
      )}
      {repo.isArchived && site && <p className="text-xs text-muted">{t.archived}</p>}
    </Card>
  );
}

function LiveStatus({ info }: { info: PagesInfo }) {
  const t = useMessages().settings.pages;
  const site = info.site!;
  const latest = info.builds[0];
  return (
    <div className="flex flex-col gap-2 rounded-md border border-line px-3 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <GlobeIcon className="text-muted" />
        <a href={site.url} target="_blank" rel="noopener noreferrer" className="font-mono text-accent hover:underline">
          {site.url}
        </a>
        <Label tone={site.visibility === "internal" ? "attention" : "neutral"}>{site.visibility === "internal" ? t.internal : t.repository}</Label>
      </div>
      {site.live ? (
        <p className="text-muted">
          {t.live} <span className="font-mono">{site.live.sha.slice(0, 7)}</span> · {t.files(site.live.files ?? 0)} · {formatBytes(site.live.bytes)} ·{" "}
          <RelativeTime value={site.live.finishedAt ?? site.live.createdAt} />
        </p>
      ) : (
        <p className="text-muted">
          {t.notLive}{" "}
          {site.source === "ci" ? t.ciHint : latest && pending(latest.state) ? t.firstBuild : ""}
        </p>
      )}
      {site.live && (
        <div>
          <a href={site.url} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-accent hover:underline">
            {t.openSite}
          </a>
        </div>
      )}
    </div>
  );
}

function SettingsForm({
  site,
  repo,
  branches,
  busy,
  onSave,
}: {
  site: PagesInfo["site"];
  repo: Repository;
  branches: string[];
  busy: boolean;
  onSave: (body: PutPagesRequest, done: string) => void;
}) {
  const id = useId();
  const t = useMessages().settings.pages;
  const [source, setSource] = useState<"branch" | "ci">(site?.source ?? "branch");
  const [visibility, setVisibility] = useState<"repository" | "internal">(site?.visibility ?? "repository");
  const branchList = branches.length > 0 ? branches : [repo.defaultBranch];

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const label = String(form.get("label") ?? "").trim();
    onSave(
      {
        source,
        branch: String(form.get("branch") ?? repo.defaultBranch),
        folder: source === "branch" ? String(form.get("folder") ?? "") : "",
        visibility,
        spa: form.get("spa") === "on",
        previews: form.get("previews") === "on",
        ...(site && label && label !== site.label ? { label } : {}),
      },
      site ? t.saved : t.enabled,
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" aria-label={t.form}>
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="mb-1 font-medium">{t.source}</legend>
        <Choice id={`${id}-branch`} name="source" checked={source === "branch"} onChange={() => setSource("branch")} title={t.branch} hint={t.branchHint} />
        <Choice
          id={`${id}-ci`}
          name="source"
          checked={source === "ci"}
          onChange={() => setSource("ci")}
          title={t.ci}
          hint={t.ciSourceHint}
        />
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t.branch}</span>
          <select name="branch" defaultValue={site?.branch ?? repo.defaultBranch} className={`${inputClass} font-mono`}>
            {branchList.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
        {source === "branch" && <Field label={t.folder} name="folder" defaultValue={site?.folder ? `/${site.folder}` : "/"} hint={t.folderHint} spellCheck={false} />}
      </div>
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="mb-1 font-medium">{t.whoCanSee}</legend>
        <Choice
          id={`${id}-repo`}
          name="visibility"
          checked={visibility === "repository"}
          onChange={() => setVisibility("repository")}
          title={t.repository}
          hint={t.repositoryHint}
        />
        <Choice
          id={`${id}-internal`}
          name="visibility"
          checked={visibility === "internal"}
          onChange={() => setVisibility("internal")}
          title={t.internal}
          hint={t.internalHint}
        />
      </fieldset>
      <div className="flex flex-col gap-2">
        <Checkbox name="previews" label={t.previews} hint={t.previewsHint} defaultChecked={site?.previews ?? true} />
        <Checkbox name="spa" label={t.spa} hint={t.spaHint} defaultChecked={site?.spa ?? false} />
      </div>
      {site && (
        <Field
          label={t.label}
          name="label"
          defaultValue={site.label}
          hint={t.labelHint}
          spellCheck={false}
        />
      )}
      <div>
        <Button type="submit" disabled={busy}>
          {site ? t.save : t.enable}
        </Button>
      </div>
    </form>
  );
}

function Choice({ id, name, checked, onChange, title, hint }: { id: string; name: string; checked: boolean; onChange: () => void; title: string; hint: string }) {
  return (
    <div className="flex items-start gap-2.5">
      <input id={id} type="radio" name={name} className="mt-0.5" checked={checked} onChange={onChange} aria-describedby={`${id}-hint`} />
      <span className="flex flex-col gap-0.5">
        <label htmlFor={id} className="font-medium">
          {title}
        </label>
        <span id={`${id}-hint`} className="text-muted">
          {hint}
        </span>
      </span>
    </div>
  );
}

function Builds({ info, manage, busy, onActivate }: { info: PagesInfo; manage: boolean; busy: boolean; onActivate: (b: PagesBuild) => void }) {
  const m = useMessages();
  const t = m.settings.pages;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{t.recentBuilds}</h3>
      <ul className="divide-y divide-line-muted rounded-md border border-line text-sm" aria-label={t.recentBuilds}>
        {info.builds.map((b) => (
          <li key={b.id} className="flex flex-col gap-1 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <PagesStateIcon state={b.state} />
              <span className="font-mono">{b.sha.slice(0, 7)}</span>
              {b.live && <Label tone="success">{t.liveLabel}</Label>}
              <span className="text-xs text-muted">
                {b.source === "ci" ? "CI" : b.folder ? `/${b.folder}` : "/"}
                {b.files !== null && ` · ${t.files(b.files)} · ${formatBytes(b.bytes)}`} · <RelativeTime value={b.finishedAt ?? b.createdAt} />
              </span>
              <span className="flex-1" />
              {manage && b.state === "ready" && !b.live && (
                <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => onActivate(b)}>
                  {t.activate}
                </Button>
              )}
            </div>
            {b.error && <p className="text-xs text-danger">{serverText(m, b.error, paramsOf(b, "errorParams"))}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

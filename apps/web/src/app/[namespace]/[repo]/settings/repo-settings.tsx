"use client";

import { NAMESPACE_PATHS, adminTemplatePath, type CreatableNamespace, type Refs, type Repository, type TemplateScope } from "@tayyar/shared";

type Permission = "repository.settings" | "branch_protection.manage" | "repository.archive" | "repository.transfer" | "repository.delete" | "member.manage";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Alert, Button, Card, DangerZone, Field, inputClass } from "@/components/ui";
import { ApiError, api, messageFor } from "@/lib/api";
import { repoApi, repoHref } from "@/lib/repo";
import { useRequireSession } from "@/lib/session";
import { usePublishPageSections, type PageSection } from "@/lib/repo-nav";
import { RepoHeader, canManage } from "../repo-header";
import { BranchProtectionSettings } from "./branch-protection";
import { CiSecrets } from "./ci-secrets";
import { DeployTargets } from "./deploy-targets";
import { PagesSettings } from "./pages-settings";
import { Collaborators } from "./collaborators";
import { useMessages, type Messages } from "@/i18n";

/**
 * Repository settings (ADR-039): description, template (ADR-065), Pages
 * (ADR-066), default branch, branch protection (ADR-043), collaborators,
 * archive, transfer, delete.
 * Sections appear only for what the caller may do; an ADMIN who is not a
 * member acts with a reason (audited override). The API decides again.
 */
export function RepoSettings() {
  const info = useRequireSession();
  const router = useRouter();
  const params = useParams<{ namespace: string; repo: string }>();
  const fullName = `${params.namespace}/${params.repo}`;
  const [repo, setRepo] = useState<Repository | null>(null);
  const [targets, setTargets] = useState<CreatableNamespace[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useMessages().settings.repo;
  const notFound = t.notFound;

  const load = useCallback(() => {
    api<Repository>(repoApi(fullName)).then(setRepo, (err) =>
      setFailure(err instanceof ApiError && err.status === 404 ? notFound : messageFor(err)),
    );
  }, [fullName, notFound]);

  useEffect(() => {
    if (!info) return;
    load();
    api<CreatableNamespace[]>(NAMESPACE_PATHS.creatable).then(setTargets, () => setTargets([]));
    api<Refs>(`${repoApi(fullName)}/refs`).then((r) => setBranches(r.branches.map((b) => b.name)), () => setBranches([]));
  }, [info, load, fullName]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;
  if (!canManage(repo)) return <Alert>{t.noPermission}</Alert>;

  const can = (p: Permission) => repo.access.permissions.includes(p);
  const isAdmin = info.user.systemRole === "ADMIN";
  const viaOverride = (p: Permission) => !can(p) && repo.access.overridePermissions.includes(p);
  const allowed = (p: Permission) => can(p) || viaOverride(p);

  /** Adds the reason an override needs; null = cancelled. */
  function withReason(p: Permission, body: object = {}): object | null {
    if (!viaOverride(p)) return body;
    const reason = window.prompt(t.overrideReason);
    if (reason === null) return null;
    return { ...body, reason };
  }

  async function run(action: () => Promise<void>, done?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (done) setNotice(done);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  function saveDescription(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const description = String(new FormData(event.currentTarget).get("description") ?? "").trim();
    void run(async () => setRepo(await api<Repository>(repoApi(fullName), { method: "PATCH", body: { description } })), t.descriptionSaved);
  }

  function setSecretScan(enabled: boolean) {
    void run(
      async () => setRepo(await api<Repository>(repoApi(fullName), { method: "PATCH", body: { secretScanEnabled: enabled } })),
      enabled ? t.secretScanOn : t.secretScanOff,
    );
  }

  /** ADR-065 §1: EVERYONE only by a system ADMIN (the API decides again). */
  function setTemplateScope(templateScope: TemplateScope | null) {
    if (
      templateScope === "EVERYONE" &&
      !window.confirm(t.confirmEveryone)
    )
      return;
    // A non-member ADMIN goes through administration, with a reason (audited override).
    let reason: string | null = null;
    if (!can("repository.settings")) {
      reason = window.prompt(t.templateOverrideReason);
      if (reason === null) return;
    }
    void run(
      async () =>
        setRepo(
          reason === null
            ? await api<Repository>(repoApi(fullName), { method: "PATCH", body: { templateScope } })
            : await api<Repository>(adminTemplatePath(fullName), { method: "PUT", body: { scope: templateScope, reason } }),
        ),
      templateScope === null ? t.notTemplateDone : templateScope === "EVERYONE" ? t.everyoneDone : t.templateDone,
    );
  }

  function saveDefaultBranch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const defaultBranch = String(new FormData(event.currentTarget).get("defaultBranch") ?? "");
    if (!defaultBranch || defaultBranch === repo!.defaultBranch) return;
    void run(
      async () => setRepo(await api<Repository>(repoApi(fullName), { method: "PATCH", body: { defaultBranch } })),
      t.defaultBranchDone(defaultBranch),
    );
  }

  function toggleArchive() {
    const archive = !repo!.isArchived;
    if (archive && !window.confirm(t.confirmArchive)) return;
    const body = withReason("repository.archive");
    if (!body) return;
    void run(
      async () => setRepo(await api<Repository>(`${repoApi(fullName)}/${archive ? "archive" : "unarchive"}`, { method: "POST", body })),
      archive ? t.archived : t.unarchived,
    );
  }

  function transfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const namespace = String(new FormData(event.currentTarget).get("namespace") ?? "").trim();
    if (!namespace) return;
    if (!window.confirm(t.confirmTransfer(namespace))) return;
    const body = withReason("repository.transfer", { namespace });
    if (!body) return;
    void run(async () => {
      const moved = await api<Repository>(`${repoApi(fullName)}/transfer`, { method: "POST", body });
      router.push(moved.access.permissions.includes("repository.read") ? repoHref(moved.fullName) : "/repos");
    });
  }

  function remove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const typed = String(new FormData(event.currentTarget).get("confirm") ?? "").trim();
    if (typed !== repo!.fullName) {
      setError(t.typeName);
      return;
    }
    const body = withReason("repository.delete");
    if (!body) return;
    void run(async () => {
      await api(repoApi(fullName), { method: "DELETE", body });
      router.push("/repos");
    });
  }

  const transferTargets = targets.filter((target) => target.path !== repo.namespace);
  const sections = [
    { id: "genel", label: t.general, show: can("repository.settings") },
    { id: "sablon", label: t.template, show: can("repository.settings") || isAdmin },
    { id: "pages", label: t.pages, show: can("repository.settings") || isAdmin },
    { id: "varsayilan-dal", label: t.defaultBranch, show: can("repository.settings") && branches.length > 0 },
    { id: "dal-koruma", label: t.branchProtection, show: can("repository.settings") || can("branch_protection.manage") },
    { id: "ek-erisimler", label: t.collaborators, show: allowed("member.manage") },
    { id: "ci-secretlari", label: t.ciSecrets, show: can("repository.settings") },
    { id: "sunucular", label: t.servers, show: can("repository.settings") },
    { id: "guvenlik", label: t.security, show: can("repository.settings") },
    { id: "tehlikeli-bolge", label: t.dangerZone, danger: true, show: allowed("repository.archive") || allowed("repository.transfer") || allowed("repository.delete") },
  ]
    .filter((x) => x.show)
    .map(({ id, label, danger }) => ({ id, label, danger }));

  return (
    <>
      <RepoHeader repo={repo} active="settings" />
      {/* ADR-055 §2: the sections are listed under "Ayarlar" in the left menu. */}
      <PublishSections sections={sections} />
      {repo.access.viaSystemRole && (
        <p className="text-sm text-muted">{t.notMember}</p>
      )}
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}

      <div className="grid max-w-[1200px] grid-cols-[minmax(0,1fr)] items-start gap-6">
        <div className="flex min-w-0 flex-col gap-6">
          {can("repository.settings") && (
            <Anchor id="genel">
              <Card title={t.general}>
                <form onSubmit={saveDescription} className="flex flex-col gap-3" aria-label={t.descriptionForm}>
                  <Field label={t.description} name="description" defaultValue={repo.description} maxLength={1000} />
                  <div>
                    <Button type="submit" disabled={busy}>
                      {t.save}
                    </Button>
                  </div>
                </form>
              </Card>
            </Anchor>
          )}

          {(can("repository.settings") || isAdmin) && (
            <Anchor id="sablon">
              <TemplateSettings repo={repo} isAdmin={isAdmin} busy={busy} onChange={setTemplateScope} />
            </Anchor>
          )}

          {(can("repository.settings") || isAdmin) && (
            <Anchor id="pages">
              {/* ADR-066 §10 */}
              <PagesSettings repo={repo} branches={branches} isAdmin={isAdmin} />
            </Anchor>
          )}

          {can("repository.settings") && branches.length > 0 && (
            <Anchor id="varsayilan-dal">
              <Card
                title={t.defaultBranch}
                description={t.defaultBranchDescription}
              >
                <form onSubmit={saveDefaultBranch} className="flex flex-col gap-3 sm:flex-row sm:items-end" aria-label={t.defaultBranch}>
                  <label className="flex flex-1 flex-col gap-1 text-sm">
                    <span className="font-medium">{t.branch}</span>
                    <select
                      name="defaultBranch"
                      defaultValue={repo.defaultBranch}
                      key={repo.defaultBranch}
                      disabled={repo.isArchived}
                      className={`${inputClass} font-mono`}
                    >
                      {branches.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Button type="submit" variant="secondary" disabled={busy || repo.isArchived}>
                    {t.change}
                  </Button>
                </form>
                {repo.isArchived && <p className="text-xs text-muted">{t.archivedNoChange}</p>}
              </Card>
            </Anchor>
          )}

          {(can("repository.settings") || can("branch_protection.manage")) && (
            <Anchor id="dal-koruma">
              <BranchProtectionSettings repo={repo} />
            </Anchor>
          )}

          {allowed("member.manage") && (
            <Anchor id="ek-erisimler">
              <Collaborators repo={repo} selfId={info.user.id} />
            </Anchor>
          )}

          {can("repository.settings") && (
            <Anchor id="ci-secretlari">
              <CiSecrets repo={repo} />
            </Anchor>
          )}

          {can("repository.settings") && (
            <Anchor id="sunucular">
              {/* ADR-082 */}
              <DeployTargets repo={repo} branches={branches} />
            </Anchor>
          )}

          {can("repository.settings") && (
            <Anchor id="guvenlik">
              {/* ADR-064 §4 */}
              <Card title={t.security}>
                <label className="flex items-start gap-2.5 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={repo.secretScanEnabled !== false}
                    disabled={busy}
                    onChange={(e) => setSecretScan(e.target.checked)}
                  />
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium">{t.secretScan}</span>
                    <span className="text-muted">
                      {t.secretScanBefore} <code className="font-mono">.env</code> {t.secretScanMiddle}{" "}
                      <code className="font-mono">tayyar:allow-secret</code> {t.secretScanAfter}
                    </span>
                  </span>
                </label>
              </Card>
            </Anchor>
          )}

          {sections.some((x) => x.id === "tehlikeli-bolge") && (
            <DangerZone id="tehlikeli-bolge">
            {allowed("repository.archive") && (
              <Card
                title={repo.isArchived ? t.unarchive : t.archive}
                description={repo.isArchived ? t.unarchiveDescription : t.archiveDescription}
              >
                <div>
                  <Button type="button" variant="secondary" disabled={busy} onClick={toggleArchive}>
                    {repo.isArchived ? t.unarchive : t.archive}
                  </Button>
                </div>
              </Card>
            )}

            {allowed("repository.transfer") && (
              <Card tone="danger" title={t.transfer} description={t.transferDescription}>
                <form onSubmit={transfer} className="flex flex-col gap-3 sm:flex-row sm:items-end" aria-label={t.transfer}>
                  {viaOverride("repository.transfer") ? (
                    <Field label={t.transferTargetFree} name="namespace" required />
                  ) : (
                    <label className="flex flex-1 flex-col gap-1 text-sm">
                      <span className="font-medium">{t.transferTarget}</span>
                      <select name="namespace" className={`${inputClass} w-auto`}>
                        {transferTargets.map((target) => (
                          <option key={target.path} value={target.path}>
                            {target.path} ({target.kind === "USER" ? t.personal : t.projectTarget(target.name)})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <Button type="submit" variant="secondary" disabled={busy || (!viaOverride("repository.transfer") && transferTargets.length === 0)}>
                    {t.transferSubmit}
                  </Button>
                </form>
              </Card>
            )}

            {allowed("repository.delete") && (
              <Card tone="danger" title={t.deleteRepo} description={t.deleteDescription}>
                <form onSubmit={remove} className="flex flex-col gap-3 sm:flex-row sm:items-end" aria-label={t.deleteRepo}>
                  <Field label={t.typeToConfirm(repo.fullName)} name="confirm" autoComplete="off" required />
                  <Button type="submit" variant="danger" disabled={busy}>
                    {t.delete}
                  </Button>
                </form>
              </Card>
            )}
            </DangerZone>
          )}
        </div>
      </div>
    </>
  );
}

function PublishSections({ sections }: { sections: PageSection[] }) {
  usePublishPageSections(sections);
  return null;
}

/** A section the settings menu can jump to; the margin keeps it clear of the top edge. */
function Anchor({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div id={id} className="scroll-mt-4">
      {children}
    </div>
  );
}


const templateChoices = (t: Messages["settings"]["repo"]): { value: TemplateScope | null; title: string; hint: string }[] => [
  { value: null, title: t.notTemplate, hint: t.notTemplateHint },
  { value: "MEMBERS", title: t.template, hint: t.templateHint },
  { value: "EVERYONE", title: t.everyone, hint: t.everyoneHint },
];

/**
 * ADR-065 §1, §8: the template flag. A new repository gets the default
 * branch's current files as one commit; history, issues and settings stay.
 */
function TemplateSettings({
  repo,
  isAdmin,
  busy,
  onChange,
}: {
  repo: Repository;
  isAdmin: boolean;
  busy: boolean;
  onChange: (scope: TemplateScope | null) => void;
}) {
  const current = repo.templateScope ?? null;
  const baseId = useId();
  const t = useMessages().settings.repo;
  return (
    <Card title={t.template} description={t.templateDescription}>
      <fieldset className="flex flex-col gap-2.5" aria-label={t.templateState}>
        {templateChoices(t).map((choice) => {
          const locked = choice.value === "EVERYONE" && !isAdmin && current !== "EVERYONE";
          const id = `${baseId}-${choice.value ?? "none"}`;
          return (
            <div key={id} className={`flex items-start gap-2.5 text-sm ${locked ? "opacity-60" : ""}`}>
              <input
                id={id}
                type="radio"
                name="templateScope"
                className="mt-0.5"
                aria-describedby={`${id}-hint`}
                checked={current === choice.value}
                disabled={busy || locked}
                onChange={() => onChange(choice.value)}
              />
              <span className="flex flex-col gap-0.5">
                <label htmlFor={id} className="font-medium">
                  {choice.title}
                </label>
                <span id={`${id}-hint`} className="text-muted">
                  {choice.hint}
                </span>
              </span>
            </div>
          );
        })}
      </fieldset>
      {current !== null && repo.isEmpty && <p className="text-xs text-attention">{t.templateEmpty}</p>}
    </Card>
  );
}

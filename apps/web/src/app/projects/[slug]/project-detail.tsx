"use client";

import { PROJECT_PATHS, type Member, type Project, type ProjectRole } from "@tayyar/shared";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { RepoListCard } from "@/components/repo-list";
import { UserPicker } from "@/components/user-picker";
import { PeopleIcon } from "@/components/icons";
import { Alert, Avatar, Box, BoxHeader, Button, buttonClass, Card, DangerZone, Field, Label, inputClass } from "@/components/ui";
import { ApiError, api, messageFor } from "@/lib/api";
import { canTouch, grantableRoles, roleLabel } from "@/lib/roles";
import { useRequireSession } from "@/lib/session";
import { useMessages } from "@/i18n";

/**
 * Project overview and members (Phase 3). The page shows only what the
 * caller's access allows, but every rule is enforced again by the API.
 * An ADMIN who is not a member manages with a reason (audited override).
 */
export function ProjectDetail() {
  const t = useMessages().pages.project;
  const info = useRequireSession();
  const router = useRouter();
  const { slug } = useParams<{ slug: string }>();
  const [project, setProject] = useState<Project | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const base = `${PROJECT_PATHS.projects}/${encodeURIComponent(slug)}`;
  const load = useCallback(() => {
    Promise.all([api<Project>(base), api<Member[]>(`${base}/members`)]).then(
      ([p, m]) => {
        setProject(p);
        setMembers(m);
      },
      (err) => {
        if (err instanceof ApiError && err.status === 404) setMissing(true);
        else setError(messageFor(err));
      },
    );
  }, [base]);

  useEffect(() => {
    if (info) load();
  }, [info, load]);

  if (!info) return null;
  if (missing) {
    return (
      <Alert>
        {t.missing}{" "}
        <Link href="/projects" className="underline">
          {t.backToProjects}
        </Link>
      </Alert>
    );
  }
  if (!project) return error ? <Alert>{error}</Alert> : null;

  const { access } = project;
  const manage = access.permissions.includes("member.manage");
  const override = !manage && access.overridePermissions.includes("member.manage");
  const roles = grantableRoles(access.role, override);

  /** null = the user cancelled the reason prompt. */
  function reasonBody(extra: object = {}): object | null {
    if (!override) return extra;
    const reason = window.prompt(t.manageReason);
    if (reason === null) return null;
    return { ...extra, reason };
  }

  async function run(action: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (done) setNotice(done);
      load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const body = reasonBody({ username: String(form.get("username") ?? "").trim(), role: String(form.get("role")) });
    if (!body) return;
    void run(async () => {
      await api(`${base}/members`, { method: "POST", body });
      formEl.reset();
    }, t.memberAdded);
  }

  function changeRole(member: Member, role: ProjectRole) {
    const body = reasonBody({ role });
    if (!body) return;
    void run(() => api(`${base}/members/${member.userId}/role`, { method: "POST", body }), t.roleUpdated);
  }

  function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = { name: String(form.get("name") ?? "").trim(), description: String(form.get("description") ?? "").trim() };
    void run(async () => setProject(await api<Project>(base, { method: "PATCH", body })), t.saved);
  }

  function deleteProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (String(new FormData(event.currentTarget).get("confirm") ?? "").trim() !== project!.slug) {
      setError(t.confirmMismatch);
      return;
    }
    let body: object = {};
    if (!access.permissions.includes("project.delete")) {
      const reason = window.prompt(t.deleteReason);
      if (reason === null) return;
      body = { reason };
    }
    void run(async () => {
      await api(base, { method: "DELETE", body });
      router.push("/projects");
    });
  }

  function remove(member: Member) {
    const self = member.userId === info!.user.id;
    if (self) {
      if (!window.confirm(t.leaveConfirm)) return;
      void run(async () => {
        await api(`${base}/members/${member.userId}`, { method: "DELETE", body: {} });
        router.push("/projects");
      });
      return;
    }
    const body = reasonBody();
    if (!body) return;
    void run(() => api(`${base}/members/${member.userId}`, { method: "DELETE", body }), t.memberRemoved);
  }

  return (
    <>
      <header className="flex flex-col gap-3 border-b border-line-muted pb-5">
        <div className="flex items-center gap-3">
          <Avatar name={project.name} size={40} square />
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight">{project.name}</h1>
            <p className="font-mono text-sm text-muted">{project.slug}</p>
          </div>
          <span className="ml-auto">
            <Label tone={access.role ? "accent" : "neutral"}>
              {access.role ? t.yourRole(roleLabel(access.role)) : access.viaSystemRole ? t.viaSystemRole : "—"}
            </Label>
          </span>
        </div>
        {project.description && <p className="text-sm text-muted">{project.description}</p>}
        {override && (
          <p className="text-sm text-muted">{t.overrideNote}</p>
        )}
      </header>

      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-w-0 flex-col gap-6">
          <RepoListCard
            title={t.repos}
            namespace={project.slug}
            actions={
              access.permissions.includes("repository.create") && (
                <Link href={`/repos/new?namespace=${encodeURIComponent(project.slug)}`} className={buttonClass("primary", "sm")}>
                  {t.newRepoHere}
                </Link>
              )
            }
          />

          {access.permissions.includes("project.settings") && (
            <Card title={t.settings} description={t.settingsText}>
              <form onSubmit={saveSettings} className="flex flex-col gap-3" aria-label={t.settings}>
                <Field label={t.name} name="name" defaultValue={project.name} required maxLength={100} />
                <Field label={t.description} name="description" defaultValue={project.description} maxLength={1000} />
                <div>
                  <Button type="submit" disabled={busy}>
                    {t.save}
                  </Button>
                </div>
              </form>
            </Card>
          )}

          {(access.permissions.includes("project.delete") || access.overridePermissions.includes("project.delete")) && (
            <DangerZone>
              <Card tone="danger" title={t.deleteTitle} description={t.deleteText}>
                <form onSubmit={deleteProject} className="flex flex-col gap-3 sm:flex-row sm:items-end" aria-label={t.deleteTitle}>
                  <Field label={t.confirmLabel(project.slug)} name="confirm" autoComplete="off" required />
                  <Button type="submit" variant="danger" disabled={busy}>
                    {t.delete}
                  </Button>
                </form>
              </Card>
            </DangerZone>
          )}
        </div>
        <aside className="flex min-w-0 flex-col gap-6">
          <Box>
            <BoxHeader>
              <PeopleIcon className="text-muted" />
              <span className="font-semibold">{t.members}</span>
              <span className="text-muted">{members.length}</span>
            </BoxHeader>
            {roles.length > 0 && (
              <form onSubmit={add} className="flex flex-col gap-2 border-b border-line-muted px-4 py-3" aria-label={t.addMember}>
                <UserPicker label={t.username} name="username" required />
                <div className="flex gap-2">
                  <select name="role" aria-label={t.role} defaultValue={roles.at(-1)} className={`${inputClass} flex-1`}>
                    {roles.map((r) => (
                      <option key={r} value={r}>
                        {roleLabel(r)}
                      </option>
                    ))}
                  </select>
                  <Button type="submit" disabled={busy}>
                    {t.add}
                  </Button>
                </div>
              </form>
            )}
            <ul className="divide-y divide-line-muted text-sm">
              {members.map((m) => {
                const self = m.userId === info.user.id;
                const editable = (manage || override) && canTouch(access.role, override, m.role) && !(self && override);
                return (
                  <li key={m.userId} className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid={`member-${m.username}`}>
                    <Avatar name={m.username} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="font-semibold">{m.displayName}</span>
                      {self && <span className="ml-2 text-xs text-muted">{t.you}</span>}
                      <span className="block text-xs text-muted">{m.username}</span>
                    </span>
                    {m.status !== "ACTIVE" && <Label tone="attention">{t.status[m.status]}</Label>}
                    <span className="flex basis-full items-center gap-2 pl-11">
                      {editable ? (
                        <select
                          aria-label={t.roleOf(m.username)}
                          value={m.role}
                          disabled={busy}
                          className={`${inputClass} flex-1 py-1 text-xs`}
                          onChange={(e) => changeRole(m, e.target.value as ProjectRole)}
                        >
                          {[...new Set([m.role, ...roles])].map((r) => (
                            <option key={r} value={r}>
                              {roleLabel(r)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Label>{roleLabel(m.role)}</Label>
                      )}
                      <span className="shrink-0">
                        {self ? (
                          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => remove(m)}>
                            {t.leave}
                          </Button>
                        ) : (
                          editable && (
                            <Button type="button" variant="outline-danger" size="sm" disabled={busy} onClick={() => remove(m)}>
                              {t.remove}
                            </Button>
                          )
                        )}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </Box>
        </aside>
      </div>
    </>
  );
}

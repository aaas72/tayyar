"use client";

import {
  ADMIN_PATHS,
  AUTH_PATHS,
  type AdminUser,
  type AuthFeatures,
  type CreateUserResponse,
  type IssuedLink,
  type SystemRole,
  type UserList,
  type UserListFilter,
} from "@tayyar/shared";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { KebabIcon, PlusIcon, SearchIcon } from "@/components/icons";
import {
  Alert,
  Avatar,
  Button,
  Field,
  Label,
  Menu,
  MenuDivider,
  MenuHeading,
  OneTimeSecret,
  PageHeader,
  Pagination,
  RelativeTime,
  SelectField,
  SidePanel,
  inputClass,
  menuItemClass,
} from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { useRequireSession } from "@/lib/session";
import { useLocale, useMessages, type Messages } from "@/i18n";
import { DeleteUserPanel, SetPasswordPanel } from "./user-panels";

type UsersTexts = Messages["admin"]["users"];

const roles = (t: UsersTexts): { value: SystemRole; label: string; hint: string }[] => [
  { value: "USER", label: t.roleUser, hint: t.roleUserHint },
  { value: "PROJECT_MANAGER", label: t.roleProjectManager, hint: t.roleProjectManagerHint },
  { value: "AUDITOR", label: t.roleAuditor, hint: t.roleAuditorHint },
  { value: "ADMIN", label: t.roleAdmin, hint: t.roleAdminHint },
];

const filters = (t: UsersTexts): { key: UserListFilter | null; label: string; count: keyof UserList["counts"] }[] => [
  { key: null, label: t.filterAll, count: "all" },
  { key: "active", label: t.active, count: "active" },
  { key: "invited", label: t.invited, count: "invited" },
  { key: "suspended", label: t.suspended, count: "suspended" },
];

function StatusLabel({ user }: { user: AdminUser }) {
  const t = useMessages().admin.users;
  if (user.status === "SUSPENDED") return <Label tone="danger">{t.suspended}</Label>;
  if (user.status === "DEACTIVATED") return <Label>{t.deactivated}</Label>;
  if (!user.activated) return <Label tone="attention">{t.invited}</Label>;
  return <Label tone="success">{t.active}</Label>;
}
const ADMIN_ONLY: SystemRole[] = ["ADMIN"];

type IssuedFor = { user: Pick<AdminUser, "id" | "username">; link: IssuedLink };

/**
 * What happened to an activation or reset link (ADR-053): e-mailed, or shown
 * once with what to do with it.
 */
function LinkResult({ issued, onShowLink, onClose }: { issued: IssuedFor; onShowLink: () => void; onClose: () => void }) {
  const m = useMessages();
  const t = m.admin.users;
  const { tag } = useLocale();
  const until = (iso: string) => new Date(iso).toLocaleString(tag, { dateStyle: "medium", timeStyle: "short" });
  const { user, link } = issued;
  const activation = link.purpose === "ACTIVATION";
  const close = (label: string): ReactNode => (
    <Button type="button" variant="secondary" size="sm" onClick={onClose}>
      {label}
    </Button>
  );
  if (link.emailedTo) {
    return (
      <Alert kind="success">
        <p className="font-semibold">{activation ? t.inviteSent : t.resetSent}</p>
        <p className="mt-1">
          {activation ? t.inviteSentTo(link.emailedTo, user.username) : t.resetSentTo(link.emailedTo)} {t.linkValidUntil(until(link.expiresAt))}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {close(t.ok)}
          <Button type="button" variant="secondary" size="sm" onClick={onShowLink}>
            {t.showLink}
          </Button>
        </div>
      </Alert>
    );
  }
  return (
    <OneTimeSecret label={activation ? t.activationLinkFor(user.username) : t.resetLinkFor(user.username)} value={link.url ?? ""}>
      <p className="mt-2">{activation ? t.passOnActivation(user.username, until(link.expiresAt)) : t.passOnReset(until(link.expiresAt))}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={() => void navigator.clipboard?.writeText(link.url ?? "")}>
          {t.copyLink}
        </Button>
        {close(t.passedOn)}
      </div>
    </OneTimeSecret>
  );
}

/**
 * ADMIN user management (ADR-036, ADR-055 §3): the list first, filters by
 * state, the actions of a row in its "⋯" menu, a new user in a side panel.
 * The API enforces every rule again.
 */
export function AdminUsers() {
  const info = useRequireSession({ roles: ADMIN_ONLY });
  const [list, setList] = useState<UserList | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<UserListFilter | null>(null);
  const [link, setLink] = useState<IssuedFor | null>(null);
  const [creating, setCreating] = useState(false);
  /** Row action open in a side panel (ADR-077). */
  const [panel, setPanel] = useState<{ kind: "password" | "delete"; user: AdminUser } | null>(null);
  /** SMTP set up: links go by e-mail (ADR-053). */
  const [emailOn, setEmailOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const m = useMessages();
  const t = m.admin.users;
  const ROLES = roles(t);
  const roleLabel = (r: SystemRole) => ROLES.find((x) => x.value === r)?.label ?? r;

  const load = useCallback((q: string, f: UserListFilter | null, p: number) => {
    const params = new URLSearchParams({ page: String(p), ...(q ? { q } : {}), ...(f ? { status: f } : {}) });
    api<UserList>(`${ADMIN_PATHS.users}?${params}`).then(setList, (err) => setError(messageFor(err)));
  }, []);

  useEffect(() => {
    if (info) load("", null, 1);
  }, [info, load]);

  useEffect(() => {
    api<AuthFeatures>(AUTH_PATHS.features).then((f) => setEmailOn(f.passwordResetByEmail), () => setEmailOn(false));
  }, []);

  const closePanel = useCallback(() => setCreating(false), []);
  const closeUserPanel = useCallback(() => setPanel(null), []);

  if (!info) return null;

  async function run(action: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (done) setNotice(done);
      load(query, filter, list?.page ?? 1);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      const res = await api<CreateUserResponse>(ADMIN_PATHS.users, {
        method: "POST",
        body: {
          username: String(form.get("username") ?? ""),
          email: String(form.get("email") ?? ""),
          displayName: String(form.get("displayName") ?? ""),
          systemRole: String(form.get("systemRole") ?? "USER"),
        },
      });
      setLink({ user: res.user, link: res.link });
      setCreating(false);
    });
  }

  const path = (u: Pick<AdminUser, "id">, action: string) => `${ADMIN_PATHS.users}/${u.id}/${action}`;
  const issueLink = (u: Pick<AdminUser, "id" | "username">, delivery?: "link") =>
    void run(async () => {
      const issued = await api<IssuedLink>(path(u, "password-reset"), { method: "POST", body: delivery ? { delivery } : {} });
      setLink({ user: u, link: issued });
    });
  const changeRole = (u: AdminUser, role: SystemRole) => {
    if (!window.confirm(t.confirmRole(u.displayName, u.username, roleLabel(role)))) return;
    void run(() => api(path(u, "role"), { method: "POST", body: { systemRole: role } }), t.roleChanged(u.username, roleLabel(role)));
  };
  const suspend = (u: AdminUser) => {
    if (!window.confirm(t.confirmSuspend(u.username))) return;
    void run(() => api(path(u, "suspend"), { method: "POST", body: {} }), t.suspendedDone(u.username));
  };
  const resetMfa = (u: AdminUser) => {
    const reason = window.prompt(t.mfaReason);
    if (reason && reason.trim().length >= 3) {
      void run(() => api(path(u, "mfa-reset"), { method: "POST", body: { reason } }), t.mfaResetDone(u.username));
    }
  };
  const panelDone = (message: string) => {
    setPanel(null);
    setError(null);
    setNotice(message);
    load(query, filter, list?.page ?? 1);
  };
  const pages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;
  const choose = (f: UserListFilter | null) => {
    setFilter(f);
    load(query, f, 1);
  };

  return (
    <>
      <PageHeader
        title={m.adminSections.users}
        description={t.description}
        actions={
          <Button type="button" leading={<PlusIcon />} onClick={() => setCreating(true)}>
            {t.newUser}
          </Button>
        }
      />

      {link && <LinkResult issued={link} onShowLink={() => issueLink(link.user, "link")} onClose={() => setLink(null)} />}
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}

      <div className="flex flex-col gap-3">
        <form
          className="relative"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            load(query, filter, 1);
          }}
        >
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            aria-label={t.search}
            className={`${inputClass} pl-9`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.searchPlaceholder}
          />
        </form>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t.filterByStatus}>
          {filters(t).map((f) => {
            const on = f.key === filter;
            return (
              <button
                key={f.label}
                type="button"
                aria-pressed={on}
                onClick={() => choose(f.key)}
                className={`rounded-full border px-3 py-1 text-sm ${on ? "border-brand bg-brand-subtle font-semibold text-fg" : "border-line bg-canvas text-muted hover:text-fg"}`}
              >
                {f.label}
                {list && <span className="ml-1.5 text-xs text-muted">{list.counts[f.count]}</span>}
              </button>
            );
          })}
        </div>
      </div>

      <div className="overflow-x-auto rounded-md border border-line bg-canvas">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line bg-subtle text-xs text-muted">
            <tr>
              <th className="px-4 py-2.5 font-semibold">{t.user}</th>
              <th className="px-4 py-2.5 font-semibold">{t.role}</th>
              <th className="px-4 py-2.5 font-semibold">{t.status}</th>
              <th className="px-4 py-2.5 font-semibold">{t.lastLogin}</th>
              <th className="w-12 px-4 py-2.5">
                <span className="sr-only">{t.actions}</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-muted">
            {list?.items.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-muted">
                  {t.noMatch}
                </td>
              </tr>
            )}
            {list?.items.map((u) => {
              const self = u.id === info.user.id;
              return (
                <tr key={u.id} data-testid={`user-${u.username}`}>
                  <td className="px-4 py-3">
                    <span className="flex items-center gap-3">
                      <Avatar name={u.username} size={32} />
                      <span className="min-w-0">
                        <span className="block font-semibold">
                          {u.displayName}
                          {self && <span className="ml-1.5 text-xs font-normal text-muted">{t.you}</span>}
                        </span>
                        <span className="block truncate text-xs text-muted">
                          {u.username} · {u.email}
                        </span>
                      </span>
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">{roleLabel(u.systemRole)}</td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <span className="flex items-center gap-1.5">
                      <StatusLabel user={u} />
                      {info.user.mfaAvailable && u.mfaEnabled && <Label tone="accent">MFA</Label>}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">{u.lastLoginAt ? <RelativeTime value={u.lastLoginAt} /> : "—"}</td>
                  <td className="px-4 py-3 text-right">
                    {!self && (
                      <Menu
                        label={t.actionsFor(u.username)}
                        summary={<KebabIcon />}
                        summaryClassName="size-8 justify-center text-muted hover:bg-inset hover:text-fg"
                        width="w-64"
                      >
                        {u.status === "ACTIVE" && (
                          <button type="button" className={menuItemClass} disabled={busy} onClick={() => issueLink(u)}>
                            {u.activated
                              ? emailOn
                                ? t.sendReset
                                : t.createReset
                              : emailOn
                                ? t.resendInvite
                                : t.createActivation}
                          </button>
                        )}
                        {u.status === "ACTIVE" && (
                          <button type="button" className={menuItemClass} disabled={busy} onClick={() => setPanel({ kind: "password", user: u })}>
                            {t.setPassword}
                          </button>
                        )}
                        <MenuDivider />
                        <MenuHeading>{t.changeRole}</MenuHeading>
                        {ROLES.filter((r) => r.value !== u.systemRole).map((r) => (
                          <button key={r.value} type="button" className={menuItemClass} disabled={busy} onClick={() => changeRole(u, r.value)}>
                            {r.label}
                          </button>
                        ))}
                        <MenuDivider />
                        {u.status === "ACTIVE" ? (
                          <button type="button" className={menuItemClass} disabled={busy} onClick={() => suspend(u)}>
                            {t.suspend}
                          </button>
                        ) : (
                          <button type="button" className={menuItemClass} disabled={busy} onClick={() => void run(() => api(path(u, "reactivate"), { method: "POST" }), t.reactivated(u.username))}>
                            {t.reactivate}
                          </button>
                        )}
                        {info.user.mfaAvailable && u.mfaEnabled && (
                          <button type="button" className={`${menuItemClass} text-danger`} disabled={busy} onClick={() => resetMfa(u)}>
                            {t.resetMfa}
                          </button>
                        )}
                        <MenuDivider />
                        <button type="button" className={`${menuItemClass} text-danger`} disabled={busy} onClick={() => setPanel({ kind: "delete", user: u })}>
                          {t.deleteUser}
                        </button>
                      </Menu>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {list && (
        <div className="flex flex-col items-center gap-1">
          <Pagination page={list.page} pages={pages} onPage={(p) => load(query, filter, p)} />
          <p className="text-xs text-muted">{t.total(list.total)}</p>
        </div>
      )}

      {panel?.kind === "password" && <SetPasswordPanel user={panel.user} onClose={closeUserPanel} onDone={panelDone} />}
      {panel?.kind === "delete" && <DeleteUserPanel user={panel.user} onClose={closeUserPanel} onDone={panelDone} />}

      {creating && (
        <SidePanel
          title={t.newUser}
          description={emailOn ? t.newUserEmail : t.newUserLink}
          onClose={closePanel}
        >
          <form onSubmit={create} className="flex flex-col gap-4" aria-label={t.createForm}>
            {error && <Alert>{error}</Alert>}
            <Field label={t.displayName} name="displayName" required maxLength={100} />
            <Field label={t.username} name="username" required minLength={3} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9\-]{1,30}[A-Za-z0-9]" hint={t.usernameHint} />
            <Field label={t.email} name="email" type="email" required maxLength={254} />
            <SelectField label={t.role} name="systemRole" defaultValue="USER" hint={ROLES.map((r) => `${r.label}: ${r.hint}`).join(" ")}>
              {ROLES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </SelectField>
            <div className="flex gap-2 pt-2">
              <Button type="submit" disabled={busy}>
                {emailOn ? t.createAndInvite : t.create}
              </Button>
              <Button type="button" variant="secondary" onClick={closePanel}>
                {m.admin.cancel}
              </Button>
            </div>
          </form>
        </SidePanel>
      )}
    </>
  );
}

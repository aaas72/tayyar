"use client";

import type { CollaboratorRole, Member, Repository } from "@tayyar/shared";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { UserPicker } from "@/components/user-picker";
import { Avatar, Alert, Button, Card, inputClass } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { repoApi } from "@/lib/repo";
import { canTouch, grantableRoles, roleLabel } from "@/lib/roles";
import { useMessages } from "@/i18n";

/**
 * Repository collaborators (Phase 3 API, ADR-038): people outside the
 * project or personal namespace with a role on this one repository. Never
 * OWNER; a MAINTAINER only grants and touches lower roles. The API decides.
 */
export function Collaborators({ repo, selfId }: { repo: Repository; selfId: string }) {
  const base = `${repoApi(repo.fullName)}/collaborators`;
  const manage = repo.access.permissions.includes("member.manage");
  const override = !manage && repo.access.overridePermissions.includes("member.manage");
  const roles = grantableRoles(repo.access.role, override).filter((r): r is CollaboratorRole => r !== "OWNER");
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useMessages().settings.collaborators;

  const load = useCallback(() => {
    api<Member[]>(base).then(setMembers, (err) => setError(messageFor(err)));
  }, [base]);
  useEffect(load, [load]);

  /** null = the reason prompt was cancelled. */
  function reasonBody(extra: object = {}): object | null {
    if (!override) return extra;
    const reason = window.prompt(t.overrideReason);
    return reason === null ? null : { ...extra, reason };
  }

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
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
      await api(base, { method: "POST", body });
      formEl.reset();
    }, t.granted);
  }

  function changeRole(member: Member, role: CollaboratorRole) {
    const body = reasonBody({ role });
    if (body) void run(() => api(`${base}/${member.userId}/role`, { method: "POST", body }), t.roleUpdated);
  }

  function remove(member: Member) {
    const body = reasonBody();
    if (body) void run(() => api(`${base}/${member.userId}`, { method: "DELETE", body }), t.removed);
  }

  return (
    <Card
      title={t.title}
      description={repo.namespaceKind === "PROJECT" ? t.projectDescription : t.personalDescription}
    >
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {(manage || override) && roles.length > 0 && (
        <form onSubmit={add} className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end" aria-label={t.grantForm}>
          <UserPicker label={t.username} name="username" required />
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{t.role}</span>
            <select name="role" defaultValue={roles.at(-1)} className={`${inputClass} w-auto`}>
              {roles.map((r) => (
                <option key={r} value={r}>
                  {roleLabel(r)}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" disabled={busy}>
            {t.add}
          </Button>
        </form>
      )}
      {members.length === 0 ? (
        <p className="text-sm text-muted">{t.none}</p>
      ) : (
        <table className="w-full text-left text-sm">
          <tbody className="divide-y divide-line-muted">
            {members.map((m) => {
              const editable = (manage || override) && canTouch(repo.access.role, override, m.role) && m.userId !== selfId;
              return (
                <tr key={m.userId} data-testid={`collaborator-${m.username}`}>
                  <td className="py-2.5">
                    <span className="flex items-center gap-2">
                      <Avatar name={m.username} size={24} />
                      <span>
                        <span className="font-semibold">{m.displayName}</span>
                        <span className="block text-xs text-muted">{m.username}</span>
                      </span>
                    </span>
                  </td>
                  <td>
                    {editable ? (
                      <select
                        aria-label={t.roleOf(m.username)}
                        value={m.role}
                        disabled={busy}
                        className={`${inputClass} w-auto py-1 text-xs`}
                        onChange={(e) => changeRole(m, e.target.value as CollaboratorRole)}
                      >
                        {[...new Set([m.role, ...roles])].map((r) => (
                          <option key={r} value={r}>
                            {roleLabel(r)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      roleLabel(m.role)
                    )}
                  </td>
                  <td className="py-2 text-right">
                    {editable && (
                      <Button type="button" variant="outline-danger" size="sm" disabled={busy} onClick={() => remove(m)}>
                        {t.remove}
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
}

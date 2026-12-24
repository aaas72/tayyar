"use client";

import {
  DEPLOY_LINK_TTL_MINUTES,
  DEPLOY_OFFLINE_MINUTES,
  DEPLOY_TARGETS_MAX,
  DeployCommandSchema,
  DeployDirectorySchema,
  deployTargetsPath,
  type DeployLink,
  type DeployTarget,
  type DeployTargetList,
  type Repository,
} from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CopyCommand } from "@/components/copy-command";
import { Alert, Button, Card, Field, Label, RelativeTime, inputClass } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { deployFailureText, issueText } from "@/lib/validation";
import { commitHref, shortOid } from "@/lib/repo";
import { useMessages } from "@/i18n";

/** Whether the server asked for its branch recently (it asks every minute). */
export function isOnline(target: Pick<DeployTarget, "lastSeenAt">, now = Date.now()): boolean {
  return target.lastSeenAt !== null && now - new Date(target.lastSeenAt).getTime() < DEPLOY_OFFLINE_MINUTES * 60_000;
}

/**
 * "Connect a server" (ADR-082): servers that pull one branch of this repository
 * with a read-only token. A one-time command, pasted once on the server, sets
 * it up; from then on the server updates itself within about a minute.
 */
export function DeployTargets({ repo, branches }: { repo: Repository; branches: string[] }) {
  const base = deployTargetsPath(repo.fullName);
  const [list, setList] = useState<DeployTarget[] | null>(null);
  const [link, setLink] = useState<DeployLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const m = useMessages().settings.servers;

  const load = useCallback(() => {
    api<DeployTargetList>(base).then((r) => setList(r.items), (err) => setError(messageFor(err)));
  }, [base]);
  useEffect(load, [load]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const directory = DeployDirectorySchema.safeParse(String(form.get("directory") ?? ""));
    const command = DeployCommandSchema.safeParse(String(form.get("command") ?? ""));
    setNotice(null);
    if (!directory.success || !command.success) {
      setError(issueText(directory.error ?? command.error, m.invalidInput));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setLink(await api<DeployLink>(`${base}/link`, { method: "POST", body: { branch: String(form.get("branch") ?? repo.defaultBranch), directory: directory.data, command: command.data } }));
    } catch (err) {
      setLink(null);
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(target: DeployTarget) {
    if (!window.confirm(m.confirmRemove(target.name))) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`${base}/${target.id}`, { method: "DELETE" });
      setNotice(m.removed(target.name));
      load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const full = (list?.length ?? 0) >= DEPLOY_TARGETS_MAX;
  const branchOptions = branches.includes(repo.defaultBranch) || branches.length === 0 ? branches : [repo.defaultBranch, ...branches];
  return (
    <Card
      title={m.title}
      description={m.description}
      actions={
        <Button type="button" size="sm" variant="secondary" onClick={load}>
          {m.refresh}
        </Button>
      }
    >
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {list && list.length === 0 && <p className="text-sm text-muted">{m.none}</p>}
      {list && list.length > 0 && (
        <ul className="divide-y divide-line-muted rounded-md border border-line text-sm" aria-label={m.list}>
          {list.map((t) => (
            <li key={t.id} className="flex flex-wrap items-start gap-3 px-3 py-2.5" data-testid={`deploy-target-${t.id}`}>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{t.name || m.unnamed}</span>
                  {isOnline(t) ? <Label tone="success">{m.online}</Label> : <Label tone="attention">{m.offline}</Label>}
                  <span className="font-mono text-xs text-muted">{t.branch}</span>
                </div>
                <p className="text-xs text-muted">
                  {m.directory} <span className="font-mono">{t.directory}</span>
                  {t.command ? (
                    <>
                      {" "}
                      {m.thenCommand} <span className="font-mono">{t.command}</span>
                    </>
                  ) : null}
                </p>
                <p className="text-xs text-muted">
                  {m.lastSeen} {t.lastSeenAt ? <RelativeTime value={t.lastSeenAt} /> : m.notYet}
                  {" · "}
                  {t.lastDeployedSha && t.lastDeployedAt ? (
                    <>
                      {m.lastDeploy}{" "}
                      <Link href={commitHref(repo.fullName, t.lastDeployedSha)} className="font-mono text-accent hover:underline">
                        {shortOid(t.lastDeployedSha)}
                      </Link>{" "}
                      <RelativeTime value={t.lastDeployedAt} />{" "}
                      {t.lastStatus === "FAILURE" ? (
                        <span className="text-danger">{m.failed}{t.lastFailure ? `: ${deployFailureText(t.lastFailure)}` : ""}</span>
                      ) : (
                        <span className="text-success">{m.succeeded}</span>
                      )}
                    </>
                  ) : (
                    m.noDeploy
                  )}
                </p>
              </div>
              <Button type="button" size="sm" variant="outline-danger" disabled={busy} onClick={() => void remove(t)}>
                {m.disconnect}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {link && (
        <div className="flex flex-col gap-3 text-sm">
          <ol className="list-decimal space-y-1 pl-5">
            <li>{m.step1}</li>
            <li>{m.step2}</li>
            <li>{m.step3}</li>
          </ol>
          <CopyCommand command={link.command} label={m.commandLabel} />
          <Alert kind="warning">
            {m.commandWarning(DEPLOY_LINK_TTL_MINUTES)}
          </Alert>
        </div>
      )}

      {full ? (
        <p className="text-xs text-muted">{m.max(DEPLOY_TARGETS_MAX)}</p>
      ) : (
        <form onSubmit={create} className="flex flex-col gap-3" aria-label={m.connectForm}>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{m.branch}</span>
            <select name="branch" defaultValue={repo.defaultBranch} key={repo.defaultBranch} className={`${inputClass} font-mono`}>
              {(branchOptions.length ? branchOptions : [repo.defaultBranch]).map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
          <Field
            label={m.targetDirectory}
            name="directory"
            placeholder="/var/www/site"
            required
            spellCheck={false}
            hint={m.targetDirectoryHint}
          />
          <Field
            label={m.command}
            name="command"
            placeholder="npm ci && npm run build"
            maxLength={500}
            spellCheck={false}
            hint={m.commandHint}
          />
          <div>
            <Button type="submit" disabled={busy}>
              {link ? m.newCommand : m.connect}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

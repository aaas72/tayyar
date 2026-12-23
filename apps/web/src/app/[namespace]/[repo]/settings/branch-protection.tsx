"use client";

import {
  PROTECTION_DEFAULTS,
  PROTECTION_ROLES,
  REQUIRED_APPROVALS_MAX,
  REQUIRED_STATUS_CHECKS_MAX,
  StatusContextSchema,
  isValidBranchPattern,
  type BranchProtection as Rule,
  type BranchProtectionList,
  type ProtectionRole,
  type ProtectionRuleFields,
  type Repository,
} from "@tayyar/shared";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ShieldIcon } from "@/components/icons";
import { Alert, Button, Card, Checkbox, Field, Label, inputClass } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { repoApi } from "@/lib/repo";
import { roleLabel } from "@/lib/roles";
import { useMessages, type Messages } from "@/i18n";

type ProtectionTexts = Messages["settings"]["protection"];

/**
 * Branch protection rules (ADR-043 §1–5): pattern, pull request and review
 * requirements, required CI checks (ADR-060 §10), force push and deletion,
 * push and merge roles. Everyone on
 * the settings page sees the rules; branch_protection.manage changes them
 * (no ADMIN override). The API decides again.
 */
export function BranchProtectionSettings({ repo }: { repo: Repository }) {
  const base = `${repoApi(repo.fullName)}/branch-protections`;
  const manage = repo.access.permissions.includes("branch_protection.manage") && !repo.isArchived;
  const [rules, setRules] = useState<Rule[] | null>(null);
  /** null = no form; "new" = create; otherwise the rule being edited */
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useMessages().settings.protection;

  const load = useCallback(() => {
    api<BranchProtectionList>(base).then((r) => setRules(r.rules), (err) => setError(messageFor(err)));
  }, [base]);
  useEffect(load, [load]);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      setEditing(null);
      load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const pattern = String(form.get("pattern") ?? "").trim();
    if (!isValidBranchPattern(pattern)) {
      setError(t.invalidPattern);
      return;
    }
    const checks = String(form.get("requiredStatusChecks") ?? "")
      .split(/[\s,]+/)
      .filter(Boolean);
    const badCheck = checks.find((c) => !StatusContextSchema.safeParse(c).success);
    if (badCheck || checks.length > REQUIRED_STATUS_CHECKS_MAX) {
      setError(badCheck ? t.invalidCheck(badCheck) : t.tooManyChecks(REQUIRED_STATUS_CHECKS_MAX));
      return;
    }
    const approvals = Number(form.get("requiredApprovals"));
    const body: ProtectionRuleFields & { pattern: string } = {
      pattern,
      requirePullRequest: form.get("requirePullRequest") === "on",
      requiredApprovals: Number.isInteger(approvals) ? Math.min(Math.max(approvals, 0), REQUIRED_APPROVALS_MAX) : 0,
      dismissStaleApprovals: form.get("dismissStaleApprovals") === "on",
      blockOnChangesRequested: form.get("blockOnChangesRequested") === "on",
      requireCodeOwnerReview: form.get("requireCodeOwnerReview") === "on",
      allowForcePush: form.get("allowForcePush") === "on",
      allowDeletion: form.get("allowDeletion") === "on",
      pushMinRole: String(form.get("pushMinRole")) as ProtectionRole,
      mergeMinRole: String(form.get("mergeMinRole")) as ProtectionRole,
      requiredStatusChecks: [...new Set(checks)].sort(),
    };
    if (editing === "new") void run(() => api(base, { method: "POST", body }), t.added(pattern));
    else if (editing) void run(() => api(`${base}/${editing.id}`, { method: "PATCH", body }), t.updated(pattern));
  }

  function remove(rule: Rule) {
    if (!window.confirm(t.confirmDelete(rule.pattern))) return;
    void run(() => api(`${base}/${rule.id}`, { method: "DELETE" }), t.deleted(rule.pattern));
  }

  return (
    <Card
      title={t.title}
      description={t.description}
      actions={
        manage && editing === null ? (
          <Button type="button" size="sm" onClick={() => setEditing("new")} leading={<ShieldIcon />}>
            {t.addRule}
          </Button>
        ) : undefined
      }
    >
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {editing !== null && (
        <RuleForm key={editing === "new" ? "new" : editing.id} rule={editing === "new" ? null : editing} busy={busy} onSubmit={save} onCancel={() => setEditing(null)} />
      )}
      {rules && rules.length === 0 && editing === null && <p className="text-sm text-muted">{t.noRules}</p>}
      {rules && rules.length > 0 && (
        <ul className="divide-y divide-line-muted text-sm" aria-label={t.rules}>
          {rules.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3" data-testid={`rule-${r.pattern}`}>
              <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-accent-subtle px-1.5 py-0.5 font-mono text-[13px] font-medium text-accent">{r.pattern}</span>
                  <span className="text-xs text-muted">{t.matching(r.matchingBranches)}</span>
                </span>
                <span className="flex flex-wrap gap-1.5">{summary(r, t)}</span>
              </span>
              {manage && editing === null && (
                <span className="flex gap-2">
                  <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setEditing(r)} aria-label={t.editRule(r.pattern)}>
                    {t.edit}
                  </Button>
                  <Button type="button" size="sm" variant="outline-danger" disabled={busy} onClick={() => remove(r)} aria-label={t.deleteRule(r.pattern)}>
                    {t.delete}
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function summary(r: Rule, t: ProtectionTexts) {
  const items = [
    r.requirePullRequest ? <Label key="pr" tone="accent">{t.prRequired}</Label> : <Label key="push">{t.directPush(roleLabel(r.pushMinRole))}</Label>,
    r.requiredApprovals > 0 && <Label key="appr" tone="success">{t.approvals(r.requiredApprovals)}</Label>,
    r.requiredApprovals > 0 && r.dismissStaleApprovals && <Label key="stale">{t.staleDismissed}</Label>,
    r.blockOnChangesRequested && <Label key="cr">{t.changesBlock}</Label>,
    r.requireCodeOwnerReview && <Label key="owners" tone="success">{t.codeOwners}</Label>,
    r.requiredStatusChecks.length > 0 && (
      <Label key="checks" tone="success">
        {t.requiredChecks(r.requiredStatusChecks.join(", "))}
      </Label>
    ),
    <Label key="merge">{t.mergeRole(roleLabel(r.mergeMinRole))}</Label>,
    r.allowForcePush && !r.requirePullRequest && <Label key="force" tone="attention">{t.forcePushAllowed}</Label>,
    r.allowDeletion && <Label key="del" tone="attention">{t.deletable}</Label>,
  ];
  return items.filter(Boolean);
}

function RuleForm({ rule, busy, onSubmit, onCancel }: { rule: Rule | null; busy: boolean; onSubmit: (e: FormEvent<HTMLFormElement>) => void; onCancel: () => void }) {
  const v: ProtectionRuleFields & { pattern: string } = rule ?? { pattern: "", ...PROTECTION_DEFAULTS };
  const [requirePr, setRequirePr] = useState(v.requirePullRequest);
  const t = useMessages().settings.protection;
  const roleSelect = (name: string, label: string, value: ProtectionRole) => (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="font-semibold">{label}</span>
      <select name={name} defaultValue={value} className={`${inputClass} w-auto`}>
        {PROTECTION_ROLES.map((r) => (
          <option key={r} value={r}>
            {t.roleAndAbove(roleLabel(r))}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4 rounded-md border border-line bg-subtle p-4" aria-label={rule ? t.editForm : t.newForm}>
      <Field
        label={t.pattern}
        name="pattern"
        required
        maxLength={255}
        defaultValue={v.pattern}
        placeholder="main, release/*, **"
        className="font-mono"
        hint={t.patternHint}
      />
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-sm font-semibold">{t.prAndReview}</legend>
        <Checkbox
          name="requirePullRequest"
          label={t.requirePr}
          hint={t.requirePrHint}
          checked={requirePr}
          onChange={(e) => setRequirePr(e.target.checked)}
        />
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-semibold">{t.requiredApprovals}</span>
          <input type="number" name="requiredApprovals" min={0} max={REQUIRED_APPROVALS_MAX} defaultValue={v.requiredApprovals} className={`${inputClass} w-24`} />
        </label>
        <Checkbox name="dismissStaleApprovals" label={t.dismissStale} defaultChecked={v.dismissStaleApprovals} />
        <Checkbox name="blockOnChangesRequested" label={t.blockOnChanges} defaultChecked={v.blockOnChangesRequested} />
        <Checkbox
          name="requireCodeOwnerReview"
          label={t.requireCodeOwners}
          hint={t.requireCodeOwnersHint}
          defaultChecked={v.requireCodeOwnerReview}
        />
        <Field
          label={t.checks}
          name="requiredStatusChecks"
          defaultValue={v.requiredStatusChecks.join(", ")}
          placeholder="ci/build"
          className="font-mono"
          hint={t.checksHint}
        />
      </fieldset>
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-sm font-semibold">{t.pushAndDelete}</legend>
        <Checkbox
          name="allowForcePush"
          label={t.allowForcePush}
          hint={requirePr ? t.forcePushWithPr : t.forcePushHint}
          defaultChecked={v.allowForcePush}
        />
        <Checkbox name="allowDeletion" label={t.allowDeletion} defaultChecked={v.allowDeletion} />
        <div className="flex flex-wrap gap-4">
          {roleSelect("pushMinRole", t.pushRole, v.pushMinRole)}
          {roleSelect("mergeMinRole", t.mergeRoleLabel, v.mergeMinRole)}
        </div>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {rule ? t.save : t.addRule}
        </Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>
          {t.cancel}
        </Button>
      </div>
    </form>
  );
}

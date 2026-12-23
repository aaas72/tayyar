"use client";

import { COMPARE_COMMIT_LIMIT, type Compare, type PullRequestDetail, type Repository } from "@tayyar/shared";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { DiffView } from "@/components/diff-view";
import { BranchIcon, ChevronLeftIcon, CommitIcon, CompareIcon, PullRequestIcon } from "@/components/icons";
import { Alert, Box, BoxHeader, Button, Checkbox, EmptyState, Field, inputClass } from "@/components/ui";
import { useMessages } from "@/i18n";
import { api, messageFor } from "@/lib/api";
import { pullHref, pullMessage, pullsApi } from "@/lib/pull";
import { compareHref, parseCompareSpec, repoApi, shortOid } from "@/lib/repo";
import { CommitTable } from "../commits/commits-view";
import { fill } from "@/i18n/fill";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";
import { MentionTextarea } from "@/components/mention-textarea";

/**
 * `/<ns>/<repo>/compare/<base>...<head>`: commits in head that are not in
 * base and the changes since their merge base (three-dot), GitHub style.
 */
export function CompareView() {
  const { info, repo, refs, failure } = useRepo({ refs: true });
  const router = useRouter();
  const m = useMessages();
  const t = m.code.compare;
  const params = useParams<{ spec?: string[] }>();
  const spec = params.spec ? parseCompareSpec(params.spec) : null;
  const base = spec?.base;
  const head = spec?.head;

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo || !refs) return null;

  const names = [...refs.branches.map((b) => b.name), ...refs.tags.map((t) => t.name)];
  const defaultHead = refs.branches.find((b) => b.name !== repo.defaultBranch)?.name ?? repo.defaultBranch;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    router.push(compareHref(repo!.fullName, String(form.get("base")), String(form.get("head"))));
  }

  const select = (name: "base" | "head", value: string, label: string) => (
    <label className="flex flex-col gap-1 text-xs">
      <span className="font-semibold text-muted">{label}</span>
      <select name={name} defaultValue={value} key={value} className={`${inputClass} w-auto min-w-40 font-mono`}>
        {!names.includes(value) && <option value={value}>{value}</option>}
        {names.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <>
      <RepoHeader repo={repo} active="compare" />
      {names.length === 0 ? (
        <Alert kind="warning">{m.code.repo.empty}</Alert>
      ) : (
        <section className="flex flex-col gap-3">
          <div>
            <h3 className="text-xl font-semibold">{t.heading}</h3>
            <p className="text-sm text-muted">{t.intro}</p>
          </div>
          <form onSubmit={submit} className="flex flex-wrap items-end gap-3 rounded-md border border-line bg-subtle p-3" aria-label={t.form}>
            <CompareIcon className="mb-2 text-muted" />
            {select("base", base ?? repo.defaultBranch, t.base)}
            <ChevronLeftIcon className="mb-2 text-muted" />
            {select("head", head ?? defaultHead, t.head)}
            <Button type="submit" variant="secondary">
              {t.submit}
            </Button>
          </form>
        </section>
      )}
      {params.spec && !spec && <Alert>{t.invalidSpec}</Alert>}
      {base && head && (
        <CompareResult
          key={`${base}\0${head}`}
          repo={repo}
          base={base}
          head={head}
          branches={refs.branches.map((b) => b.name)}
        />
      )}
    </>
  );
}

function CompareResult({ repo, base, head, branches }: { repo: Repository; base: string; head: string; branches: string[] }) {
  const fullName = repo.fullName;
  const t = useMessages().code.compare;
  const [result, setResult] = useState<Compare | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Compare>(`${repoApi(fullName)}/compare?${new URLSearchParams({ base, head })}`).then(setResult, (err) => setError(messageFor(err)));
  }, [fullName, base, head]);

  if (error) return <Alert>{error}</Alert>;
  if (!result) return null;
  return (
    <>
      {result.mergeBase === null ? (
        <Alert kind="warning">
          {fill(t.noCommonHistory, { base: <span className="font-mono">{result.base.ref}</span>, head: <span className="font-mono">{result.head.ref}</span> })}
        </Alert>
      ) : result.ahead === 0 ? (
        <Box>
          <EmptyState icon={<BranchIcon size={24} />} title={t.nothingTitle}>
            {fill(t.nothing(result.behind), { head: <span className="font-mono">{result.head.ref}</span>, base: <span className="font-mono">{result.base.ref}</span> })}
          </EmptyState>
        </Box>
      ) : (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-md border border-line bg-canvas px-4 py-3 text-sm">
          <p data-testid="compare-summary">
            {fill(t.summary(result.ahead, result.behind), {
              head: <span className="font-mono font-semibold">{result.head.ref}</span>,
              base: <span className="font-mono">{result.base.ref}</span>,
              mergeBase: <span className="font-mono">{shortOid(result.mergeBase)}</span>,
            })}
          </p>
          <span className="flex items-center gap-1.5 text-muted">
            <CommitIcon /> {t.commits(result.ahead)}
          </span>
          {result.diff && <span className="text-muted">{t.filesChanged(result.diff.fileCount)}</span>}
        </div>
      )}
      {result.mergeBase !== null && result.ahead > 0 && branches.includes(base) && branches.includes(head) && base !== head && canOpenPull(repo) && (
        <NewPullForm repo={repo} base={base} head={head} commits={result.commits} />
      )}
      {result.commits.length > 0 && <CommitTable fullName={fullName} commits={result.commits} />}
      {result.ahead > COMPARE_COMMIT_LIMIT && <p className="text-xs text-muted">{t.limited(COMPARE_COMMIT_LIMIT)}</p>}
      {result.diff && <DiffView diff={result.diff} />}
    </>
  );
}

const canOpenPull = (repo: Repository) => repo.access.permissions.includes("pull_request.create") && !repo.isArchived;

/** Opens a pull request from head into base (only between two branches). */
function NewPullForm({ repo, base, head, commits }: { repo: Repository; base: string; head: string; commits: Compare["commits"] }) {
  const router = useRouter();
  const t = useMessages().code.compare;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One commit: its subject, like GitHub; otherwise the branch name.
  const title = commits.length === 1 && commits[0] ? commits[0].subject : head.replace(/[-_/]+/g, " ");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const pr = await api<PullRequestDetail>(pullsApi(repo.fullName), {
        method: "POST",
        body: { title: String(form.get("title") ?? "").trim(), body: String(form.get("body") ?? ""), source: head, target: base, draft: form.get("draft") === "on" },
      });
      router.push(pullHref(repo.fullName, pr.number));
    } catch (err) {
      setError(pullMessage(err));
      setBusy(false);
    }
  }

  return (
    <Box>
      <BoxHeader className="flex items-center gap-2 text-sm font-semibold">
        <PullRequestIcon /> {t.createPull}
      </BoxHeader>
      <form onSubmit={submit} aria-label={t.createPull} className="flex flex-col gap-3 px-4 py-3">
        <Field label={t.title} name="title" defaultValue={title} required maxLength={256} />
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-semibold">{t.description}</span>
          <MentionTextarea repo={repo.fullName} name="body" rows={6} maxLength={65536} placeholder={t.markdown} className={`${inputClass} font-mono`} />
        </label>
        <Checkbox name="draft" label={t.draft} hint={t.draftHint} />
        {error && <Alert>{error}</Alert>}
        <div>
          <Button type="submit" disabled={busy}>
            {t.createPull}
          </Button>
        </div>
      </form>
    </Box>
  );
}

"use client";

import { isSemverTag, parseSemverTag, RELEASE_NOTES_MAX, RELEASE_TITLE_MAX, type GeneratedNotes, type Release } from "@tayyar/shared";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";
import { TagIcon } from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { Alert, Button, Checkbox, Field, SelectField, inputClass } from "@/components/ui";
import { useMessages } from "@/i18n";
import { api } from "@/lib/api";
import { releaseHref, releaseMessage, releasesHref } from "@/lib/release";
import { repoApi } from "@/lib/repo";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";

type Submit = "publish" | "draft" | "save";

/**
 * Release form (ADR-044 §4-7). The version is SemVer (checked here for a
 * hint, decided by the API). An existing tag is used as it is; otherwise the
 * release needs a target and the tag is written on publishing. A published
 * release keeps its tag and target. "Generate notes" fills the notes from
 * the pull requests and commits since the previous version.
 */
export function ReleaseForm({ mode }: { mode: "create" | "edit" }) {
  const { info, repo, refs, failure } = useRepo({ refs: true });
  const params = useParams<{ tag?: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const editTag = mode === "edit" ? decodeURIComponent(params.tag ?? "") : null;
  const notesId = useId();
  const m = useMessages();
  const t = m.code.releaseForm;

  const [original, setOriginal] = useState<Release | null>(null);
  const [tagName, setTagName] = useState(mode === "create" ? (search.get("tag") ?? "") : "");
  const [target, setTarget] = useState("");
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [prerelease, setPrerelease] = useState(false);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info2, setInfo2] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!repo || !editTag) return;
    api<Release>(`${repoApi(repo.fullName)}/releases/${encodeURIComponent(editTag)}`).then(
      (r) => {
        setOriginal(r);
        setTagName(r.tagName);
        setTitle(r.title);
        setNotes(r.notes);
        setPrerelease(r.prerelease);
        if (!r.tagExists) setTarget(r.targetOid);
      },
      (err) => setError(releaseMessage(err)),
    );
  }, [repo, editTag]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo || !refs) return null;
  if (!repo.access.permissions.includes("release.manage") || repo.isArchived) {
    return (
      <>
        <RepoHeader repo={repo} active="releases" />
        <Alert>{repo.isArchived ? t.archived : t.forbidden}</Alert>
      </>
    );
  }
  if (mode === "edit" && !original) return error ? <Alert>{error}</Alert> : null;

  const published = original !== null && !original.draft;
  const validVersion = isSemverTag(tagName);
  const forcedPre = (parseSemverTag(tagName)?.prerelease.length ?? 0) > 0;
  const tagExists = refs.tags.some((t) => t.name === tagName);
  // The default branch until the user picks another target.
  const chosenTarget = target || refs.defaultBranch;
  const targetIsBranch = refs.branches.some((b) => b.name === (target || refs.defaultBranch));
  const fullName = repo.fullName;

  async function generate() {
    if (!validVersion) {
      setError(t.needVersion);
      return;
    }
    if (notes.trim() && !window.confirm(t.confirmReplace)) return;
    setBusy(true);
    setError(null);
    try {
      const generated = await api<GeneratedNotes>(`${repoApi(fullName)}/releases/generate-notes`, {
        method: "POST",
        body: { tagName, ...(tagExists ? {} : { target: chosenTarget }) },
      });
      setNotes(generated.markdown);
      setInfo2(t.generated(generated.previousTag, generated.pullRequestCount, generated.commitCount, generated.truncated));
    } catch (err) {
      setError(releaseMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const intent = ((event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ?? "save") as Submit;
    if (!validVersion) {
      setError(t.semver);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const withTarget = tagExists ? {} : { target: chosenTarget };
      if (mode === "create") {
        await api<Release>(`${repoApi(fullName)}/releases`, {
          method: "POST",
          body: { tagName, title, notes, prerelease: prerelease || forcedPre, draft: intent === "draft", ...withTarget },
        });
      } else {
        const body = published ? { title, notes, prerelease } : { tagName, title, notes, prerelease: prerelease || forcedPre, ...withTarget };
        await api<Release>(`${repoApi(fullName)}/releases/${encodeURIComponent(original!.tagName)}`, { method: "PATCH", body });
        if (intent === "publish") await api(`${repoApi(fullName)}/releases/${encodeURIComponent(tagName)}/publish`, { method: "POST" });
      }
      router.push(releaseHref(fullName, tagName));
    } catch (err) {
      setError(releaseMessage(err));
      setBusy(false);
    }
  }

  return (
    <>
      <RepoHeader repo={repo} active="releases" />
      <nav aria-label={m.code.repo.location} className="text-sm">
        <Link href={releasesHref(fullName)} className="text-accent hover:underline">
          {m.code.releases.releases}
        </Link>
        <span className="text-muted"> / </span>
        <span>{mode === "create" ? t.newRelease : t.editing(original!.tagName)}</span>
      </nav>
      {error && <Alert>{error}</Alert>}
      <form onSubmit={(e) => void submit(e)} className="flex max-w-3xl flex-col gap-4" aria-label={mode === "create" ? t.newRelease : t.editRelease}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          <div className="sm:w-64">
            <Field
              label={t.version}
              name="tagName"
              required
              maxLength={255}
              placeholder="v1.0.0"
              className="font-mono"
              value={tagName}
              disabled={published}
              list="release-tags"
              aria-invalid={tagName !== "" && !validVersion}
              onChange={(e) => setTagName(e.target.value.trim())}
              hint={
                tagName === ""
                  ? t.versionHint
                  : !validVersion
                    ? t.invalidVersion
                    : tagExists
                      ? t.existingTag
                      : t.newTag
              }
            />
            <datalist id="release-tags">
              {refs.tags.filter((t) => isSemverTag(t.name)).map((t) => (
                <option key={t.name} value={t.name} />
              ))}
            </datalist>
          </div>
          {!tagExists && !published && (
            <SelectField label={t.target} name="target" value={chosenTarget} className="w-auto font-mono" onChange={(e) => setTarget(e.target.value)}>
              {!targetIsBranch && target && <option value={target}>{target.slice(0, 12)}</option>}
              {refs.branches.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </SelectField>
          )}
        </div>
        <Field label={t.title} name="title" required maxLength={RELEASE_TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={tagName || t.titlePlaceholder} />
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={notesId} className="text-sm font-semibold">
              {t.notes}
            </label>
            <span className="flex items-center gap-1">
              <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void generate()}>
                {t.generate}
              </Button>
              <Button type="button" size="sm" variant="invisible" aria-pressed={preview} onClick={() => setPreview(!preview)}>
                {preview ? t.edit : t.preview}
              </Button>
            </span>
          </div>
          {preview ? (
            <div className="min-h-40 rounded-md border border-line px-4 py-3" data-testid="notes-preview">
              {notes.trim() ? <Markdown>{notes}</Markdown> : <p className="text-sm italic text-muted">{t.nothingToPreview}</p>}
            </div>
          ) : (
            <textarea
              id={notesId}
              name="notes"
              maxLength={RELEASE_NOTES_MAX}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className={`${inputClass} min-h-64 font-mono text-xs`}
              placeholder={t.notesPlaceholder}
            />
          )}
          {info2 && <p className="text-xs text-muted">{info2}</p>}
        </div>
        <Checkbox
          label={t.prerelease}
          hint={forcedPre ? t.forcedPre : t.prereleaseHint}
          checked={prerelease || forcedPre}
          disabled={forcedPre}
          onChange={(e) => setPrerelease(e.target.checked)}
        />
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          {mode === "create" ? (
            <>
              <Button type="submit" value="publish" variant="primary" disabled={busy} leading={<TagIcon />}>
                {t.publish}
              </Button>
              <Button type="submit" value="draft" variant="secondary" disabled={busy}>
                {t.saveDraft}
              </Button>
            </>
          ) : (
            <>
              <Button type="submit" value="save" variant={published ? "primary" : "secondary"} disabled={busy}>
                {t.save}
              </Button>
              {!published && (
                <Button type="submit" value="publish" variant="primary" disabled={busy} leading={<TagIcon />}>
                  {t.saveAndPublish}
                </Button>
              )}
            </>
          )}
        </div>
      </form>
    </>
  );
}

"use client";

import { CODEOWNERS_MAX_BYTES, CODEOWNERS_MAX_LINES, CODEOWNERS_PATHS, type CodeOwnersFile, type CodeOwnersProblem } from "@tayyar/shared";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui";
import { currentMessages, useMessages, type Messages } from "@/i18n";
import { api } from "@/lib/api";
import { repoApi } from "@/lib/repo";
import { fill } from "@/i18n/fill";

/** What is wrong with a line, in words. Values are rendered as text by the caller. */
export function problemText(p: CodeOwnersProblem, t: Messages["code"]["codeOwners"] = currentMessages().code.codeOwners): string {
  switch (p.kind) {
    case "too_large":
      return t.tooLarge(CODEOWNERS_MAX_BYTES / 1024, CODEOWNERS_MAX_LINES);
    case "invalid_pattern":
      return t.invalidPattern(p.value ?? "");
    case "unsupported_owner":
      return t.unsupportedOwner(p.value ?? "");
    case "invalid_owner":
      return t.invalidOwner(p.value ?? "");
    case "unknown_owner":
      return t.unknownOwner(p.value ?? "");
  }
}

/**
 * Above a CODEOWNERS file (ADR-073 §7): its problems with line numbers, or
 * that another file takes precedence. Nothing when it is in use and clean.
 */
export function CodeOwnersCheck({ fullName, refName, path }: { fullName: string; refName: string; path: string }) {
  const t = useMessages().code.codeOwners;
  const candidate = (CODEOWNERS_PATHS as readonly string[]).includes(path);
  const [file, setFile] = useState<CodeOwnersFile | null>(null);
  useEffect(() => {
    if (!candidate) return;
    // a warning only; the file shows without it
    api<CodeOwnersFile>(`${repoApi(fullName)}/code-owners?${new URLSearchParams({ ref: refName })}`).then(setFile, () => setFile(null));
  }, [candidate, fullName, refName]);
  if (!candidate || !file || file.ref !== refName) return null;
  if (file.path !== path) {
    return (
      <Alert kind="warning">
        {fill(t.notUsed, { path: <span className="font-mono">{file.path}</span> })}
      </Alert>
    );
  }
  if (file.problems.length === 0) return null;
  return (
    <Alert kind="warning">
      <div data-testid="code-owners-problems">
        <p className="font-semibold">{t.problems(file.problems.length)}</p>
        <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-5">
          {file.problems.map((p, i) => (
            <li key={i}>
              {p.line !== null && <span className="font-mono">{t.line(p.line)}</span>}
              {problemText(p, t)}
            </li>
          ))}
        </ul>
      </div>
    </Alert>
  );
}

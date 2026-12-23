"use client";

import { PagesAuthQuerySchema, type PagesAuthResponse } from "@tayyar/shared";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { AuthShell, LinkButton } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { pagesMessage } from "@/lib/pages";
import { useSession } from "@/lib/session";
import { useMessages } from "@/i18n";

/** The kind picks the heading in the current language; the text comes from the API error. */
type Failure = { kind: "notFound" | "failed"; text: string };

/**
 * ADR-066 §4 step 2: a site sent the browser here because it has no login
 * for it. Signed in, the app asks for a one-time code and goes back to the
 * site with it; the site checks the code and sets its own cookie. The app
 * cookie never leaves this origin.
 */
export function PagesAuth() {
  const pages = useMessages().pages;
  const m = pages.pagesAuth;
  const { state } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const [failure, setFailure] = useState<Failure | null>(null);
  const asked = useRef(false);
  const query = useMemo(
    () =>
      PagesAuthQuerySchema.safeParse({
        site: params.get("site") ?? "",
        ...(params.get("preview") ? { preview: params.get("preview") } : {}),
        path: params.get("path") ?? "/",
      }),
    [params],
  );

  useEffect(() => {
    if (state.status === "anonymous") {
      // back here after the login, with the site and path
      router.replace(`/login?next=${encodeURIComponent(`/pages-auth?${params.toString()}`)}`);
      return;
    }
    if (state.status !== "authenticated" || asked.current) return;
    const { session } = state.info;
    if (session.state === "MFA_PENDING") {
      router.replace("/login/mfa");
      return;
    }
    if (session.state === "MFA_ENROLLMENT") {
      router.replace("/mfa-setup");
      return;
    }
    if (!query.success) return;
    asked.current = true;
    api<PagesAuthResponse>("/api/v1/pages-auth", { method: "POST", body: query.data }).then(
      ({ url }) => window.location.replace(url),
      (err) =>
        setFailure(
          err instanceof ApiError && err.status === 404
            ? { kind: "notFound", text: pagesMessage(err) }
            : { kind: "failed", text: pagesMessage(err) },
        ),
    );
  }, [state, params, router, query]);

  const shown = query.success ? failure && { title: m[failure.kind], text: failure.text } : { title: m.invalid, text: m.invalidText };
  if (shown) {
    return (
      <AuthShell title={shown.title}>
        <div className="flex flex-col gap-4 text-sm">
          <p role="alert">{shown.text}</p>
          <LinkButton href="/" variant="secondary">
            {pages.backHome}
          </LinkButton>
        </div>
      </AuthShell>
    );
  }
  return (
    <AuthShell title={m.redirecting}>
      <p className="text-sm text-muted" role="status">
        {m.verifying}
      </p>
    </AuthShell>
  );
}

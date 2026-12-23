"use client";

import { PROJECT_PATHS, type Project, type SystemRole } from "@tayyar/shared";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { UserPicker } from "@/components/user-picker";
import { Alert, Button, Card, Field } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { useRequireSession } from "@/lib/session";
import { useMessages } from "@/i18n";

const CREATORS: SystemRole[] = ["ADMIN", "PROJECT_MANAGER"];

/** ADMIN and PROJECT_MANAGER (ADR-035); the first OWNER is the creator unless named (ADR-038 §2). */
export function CreateProjectForm() {
  const m = useMessages().pages.newProject;
  const info = useRequireSession({ roles: CREATORS });
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!info) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    setBusy(true);
    setError(null);
    try {
      const project = await api<Project>(PROJECT_PATHS.projects, {
        method: "POST",
        body: {
          slug: text("slug"),
          name: text("name"),
          ...(text("description") ? { description: text("description") } : {}),
          ...(text("ownerUsername") ? { ownerUsername: text("ownerUsername") } : {}),
        },
      });
      router.push(project.access.role ? `/projects/${project.slug}` : "/projects");
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Card title={m.card} description={m.cardText}>
      {error && <Alert>{error}</Alert>}
      <form onSubmit={submit} className="flex flex-col gap-3" aria-label={m.form}>
        <Field label={m.slug} name="slug" required minLength={3} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9\-]{1,30}[A-Za-z0-9]" hint={m.slugHint} />
        <Field label={m.name} name="name" required maxLength={100} />
        <Field label={m.description} name="description" maxLength={1000} />
        <UserPicker label={m.owner} name="ownerUsername" hint={m.ownerHint} />
        <Button type="submit" disabled={busy}>
          {m.create}
        </Button>
      </form>
    </Card>
  );
}

import type { Metadata } from "next";
import { PageShell } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { CreateProjectForm } from "./create-project-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).frame.newProject} · Tayyar` };
}

export default function NewProjectPage() {
  return (
    <PageShell title={<Text section="frame" id="newProject" />}>
      <CreateProjectForm />
    </PageShell>
  );
}

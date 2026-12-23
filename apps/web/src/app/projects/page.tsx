import type { Metadata } from "next";
import { PageHeader, WideShell } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { ProjectList } from "./project-list";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).nav.projects} · Tayyar` };
}

export default function ProjectsPage() {
  return (
    <WideShell>
      <PageHeader title={<Text section="nav" id="projects" />} />
      <ProjectList />
    </WideShell>
  );
}

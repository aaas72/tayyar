import type { Metadata } from "next";
import { WideShell } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { ProjectDetail } from "./project-detail";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).pages.projectTitle} · Tayyar` };
}

export default function ProjectPage() {
  return (
    <WideShell>
      <ProjectDetail />
    </WideShell>
  );
}

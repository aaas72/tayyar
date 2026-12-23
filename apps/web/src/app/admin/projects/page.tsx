import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { AdminProjects } from "./admin-projects";

export async function generateMetadata(): Promise<Metadata> {
  const m = await requestMessages();
  return { title: `${m.adminSections.projects} · ${m.frame.administration} · Tayyar` };
}

export default function AdminProjectsPage() {
  return (
    <>
      <PageHeader title={<Text section="adminSections" id="projects" />} description={<Text section="admin" id="projectsDescription" />} />
      <AdminProjects />
    </>
  );
}

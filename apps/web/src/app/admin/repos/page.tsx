import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { DeletedRepos } from "./deleted-repos";

export async function generateMetadata(): Promise<Metadata> {
  const m = await requestMessages();
  return { title: `${m.adminSections.repos} · Tayyar` };
}

export default function AdminReposPage() {
  return (
    <>
      <PageHeader title={<Text section="adminSections" id="repos" />} description={<Text section="admin" id="reposDescription" />} />
      <DeletedRepos />
    </>
  );
}

import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { CiAdminView } from "./ci-admin-view";

export async function generateMetadata(): Promise<Metadata> {
  const m = await requestMessages();
  return { title: `${m.adminSections.ci} · ${m.frame.administration} · Tayyar` };
}

export default function AdminCiPage() {
  return (
    <>
      <PageHeader title={<Text section="adminSections" id="ci" />} description={<Text section="admin" id="ciDescription" />} />
      <CiAdminView />
    </>
  );
}

import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { AuditView } from "./audit-view";

export async function generateMetadata(): Promise<Metadata> {
  const m = await requestMessages();
  return { title: `${m.adminSections.audit} · Tayyar` };
}

export default function AdminAuditPage() {
  return (
    <>
      <PageHeader title={<Text section="adminSections" id="audit" />} description={<Text section="admin" id="auditDescription" />} />
      <AuditView />
    </>
  );
}

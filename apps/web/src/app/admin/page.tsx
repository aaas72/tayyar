import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { SystemOverview } from "./system-overview";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).frame.administration} · Tayyar` };
}

export default function AdminOverviewPage() {
  return (
    <>
      <PageHeader title={<Text section="adminSections" id="overview" />} description={<Text section="admin" id="overviewDescription" />} />
      <SystemOverview />
    </>
  );
}

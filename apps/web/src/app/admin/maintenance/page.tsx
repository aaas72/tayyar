import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { MaintenanceView } from "./maintenance-view";

export async function generateMetadata(): Promise<Metadata> {
  const m = await requestMessages();
  return { title: `${m.adminSections.maintenance} · ${m.frame.administration} · Tayyar` };
}

export default function AdminMaintenancePage() {
  return (
    <>
      <PageHeader title={<Text section="adminSections" id="maintenance" />} description={<Text section="admin" id="maintenanceDescription" />} />
      <MaintenanceView />
    </>
  );
}

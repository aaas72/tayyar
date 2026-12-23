import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { SecuritySettings } from "./security-settings";

export async function generateMetadata(): Promise<Metadata> {
  const m = await requestMessages();
  return { title: `${m.account.security} · Tayyar` };
}

export default function SecurityPage() {
  return (
    <>
      <PageHeader title={<Text section="account" id="security" />} description={<Text section="settings" id="securityDescription" />} />
      <SecuritySettings />
    </>
  );
}

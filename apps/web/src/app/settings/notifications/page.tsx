import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { NotificationSettings } from "./notification-settings";

export async function generateMetadata(): Promise<Metadata> {
  const m = await requestMessages();
  return { title: `${m.account.notifications} · Tayyar` };
}

export default function NotificationSettingsPage() {
  return (
    <>
      <PageHeader title={<Text section="account" id="notifications" />} description={<Text section="settings" id="notificationsDescription" />} />
      <NotificationSettings />
    </>
  );
}

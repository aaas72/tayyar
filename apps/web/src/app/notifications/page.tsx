import type { Metadata } from "next";
import { Suspense } from "react";
import { PageShell } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { NotificationsView } from "./notifications-view";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).account.notifications} · Tayyar` };
}

export default function Page() {
  return (
    <PageShell title={<Text section="account" id="notifications" />}>
      <Suspense>
        <NotificationsView />
      </Suspense>
    </PageShell>
  );
}

import { AuthShell } from "@/components/ui";
import type { Metadata } from "next";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { SetupPasswordForm } from "./setup-password-form";

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: `${(await requestMessages()).pages.setupPasswordTitle} · Tayyar`,
    // The page is reached through one-time links; keep it out of referrers.
    referrer: "no-referrer",
  };
}

export default function SetupPasswordPage() {
  return (
    <AuthShell title={<Text section="pages" id="setupPasswordTitle" />}>
      <SetupPasswordForm />
    </AuthShell>
  );
}

import type { Metadata } from "next";
import { PageShell } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { MfaSetupFlow } from "./mfa-setup-flow";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).pages.mfaSetupTitle} · Tayyar` };
}

export default function MfaSetupPage() {
  return (
    <PageShell title={<Text section="pages" id="mfaSetupTitle" />}>
      <MfaSetupFlow />
    </PageShell>
  );
}

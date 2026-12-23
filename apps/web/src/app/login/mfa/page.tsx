import { AuthShell } from "@/components/ui";
import type { Metadata } from "next";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { MfaVerifyForm } from "./mfa-verify-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).pages.mfaVerifyTitle} · Tayyar` };
}

export default function MfaVerifyPage() {
  return (
    <AuthShell title={<Text section="pages" id="mfaVerifyTitle" />}>
      <MfaVerifyForm />
    </AuthShell>
  );
}

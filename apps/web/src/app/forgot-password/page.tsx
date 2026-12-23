import { AuthShell } from "@/components/ui";
import type { Metadata } from "next";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { ForgotPasswordForm } from "./forgot-password-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).forgotPassword.pageTitle} · Tayyar` };
}

export default function ForgotPasswordPage() {
  return (
    <AuthShell title={<Text section="forgotPassword" id="heading" />}>
      <ForgotPasswordForm />
    </AuthShell>
  );
}

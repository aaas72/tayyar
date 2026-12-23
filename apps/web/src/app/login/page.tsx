import { AuthShell } from "@/components/ui";
import type { Metadata } from "next";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { LoginForm } from "./login-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).login.pageTitle} · Tayyar` };
}

export default function LoginPage() {
  return (
    <AuthShell title={<Text section="login" id="heading" />}>
      <LoginForm />
    </AuthShell>
  );
}

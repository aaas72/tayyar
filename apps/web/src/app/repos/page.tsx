import type { Metadata } from "next";
import { PageHeader, WideShell } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { ReposPage } from "./repos-page";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).nav.repos} · Tayyar` };
}

export default function Page() {
  return (
    <WideShell>
      <PageHeader title={<Text section="nav" id="repos" />} />
      <ReposPage />
    </WideShell>
  );
}

import type { Metadata } from "next";
import { Suspense } from "react";
import { PageShell } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { CreateRepoForm } from "./create-repo-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).frame.newRepo} · Tayyar` };
}

export default function NewRepoPage() {
  return (
    <PageShell title={<Text section="frame" id="newRepo" />}>
      <Suspense>
        <CreateRepoForm />
      </Suspense>
    </PageShell>
  );
}

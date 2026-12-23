import type { Metadata } from "next";
import { Suspense } from "react";
import { WideShell } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { SearchView } from "./search-view";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).pages.searchTitle} · Tayyar` };
}

export default function Page() {
  return (
    <WideShell>
      <Suspense>
        <SearchView />
      </Suspense>
    </WideShell>
  );
}

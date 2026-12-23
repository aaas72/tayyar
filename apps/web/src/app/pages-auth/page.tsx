import type { Metadata } from "next";
import { Suspense } from "react";
import { requestMessages } from "@/i18n/server";
import { PagesAuth } from "./pages-auth";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).pages.pagesAuthTitle} · Tayyar` };
}

export default function Page() {
  return (
    <Suspense>
      <PagesAuth />
    </Suspense>
  );
}

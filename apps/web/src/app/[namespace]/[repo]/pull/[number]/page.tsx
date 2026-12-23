import type { Metadata } from "next";
import { requestMessages } from "@/i18n/server";
import { PullView } from "../pull-view";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).review.pull.pageTitle} · Tayyar` };
}

export default function Page() {
  return (
    <main className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-5 px-4 py-6 sm:px-6 lg:px-8">
      <PullView tab="conversation" />
    </main>
  );
}

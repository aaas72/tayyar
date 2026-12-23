import type { Metadata } from "next";
import { requestMessages } from "@/i18n/server";
import { ProfileView } from "./profile-view";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).pages.profileTitle} · Tayyar` };
}

/** Profile of a user (ADR-047 §1): /<username>, the personal namespace path. */
export default function Page() {
  return (
    <main className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <ProfileView />
    </main>
  );
}

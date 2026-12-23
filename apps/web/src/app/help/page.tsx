import type { Metadata } from "next";
import { requestMessages } from "@/i18n/server";
import { HelpView } from "./help-view";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).help.pageTitle} · Tayyar` };
}

export default function Page() {
  return <HelpView />;
}

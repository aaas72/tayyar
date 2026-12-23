import type { Metadata } from "next";
import { requestMessages } from "@/i18n/server";
import { AdminUsers } from "./admin-users";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${(await requestMessages()).adminSections.users} · Tayyar` };
}

export default function AdminUsersPage() {
  return <AdminUsers />;
}

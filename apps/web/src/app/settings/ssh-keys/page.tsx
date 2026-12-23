import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { requestMessages } from "@/i18n/server";
import { Text } from "@/i18n/text";
import { SshKeysSettings } from "./ssh-keys-settings";

export async function generateMetadata(): Promise<Metadata> {
  const m = await requestMessages();
  return { title: `${m.account["ssh-keys"]} · Tayyar` };
}

export default function SshKeysPage() {
  return (
    <>
      <PageHeader title={<Text section="account" id="ssh-keys" />} description={<Text section="settings" id="sshKeysDescription" />} />
      <SshKeysSettings />
    </>
  );
}

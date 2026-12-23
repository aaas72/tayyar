import type { ReactNode } from "react";
import { BellIcon, KeyIcon, ShieldIcon } from "@/components/icons";
import type { Messages } from "@/i18n";

/** Account settings pages, listed in the left menu while one is open (ADR-055 §2); labels from the dictionary (ADR-084). */
export const ACCOUNT_SECTIONS: readonly { key: keyof Messages["account"]; href: string; icon: ReactNode }[] = [
  { key: "security", href: "/settings/security", icon: <ShieldIcon /> },
  { key: "ssh-keys", href: "/settings/ssh-keys", icon: <KeyIcon /> },
  { key: "notifications", href: "/settings/notifications", icon: <BellIcon /> },
];

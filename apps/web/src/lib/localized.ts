import { DICTIONARIES, currentMessages, type Messages } from "@/i18n/dictionaries";

/**
 * A label map whose values are read from the current dictionary each time
 * one is read (at render, never at module load), so screens that index it
 * (`NOTIFICATION_TEXT[n.type]`) follow a language switch (ADR-084). The keys
 * come from the reference dictionary; every language has the same ones.
 */
export function localizedRecord<K extends string>(pick: (m: Messages) => Record<K, string>): Readonly<Record<K, string>> {
  const out = {} as Record<K, string>;
  for (const key of Object.keys(pick(DICTIONARIES.tr)) as K[]) {
    Object.defineProperty(out, key, { enumerable: true, get: () => pick(currentMessages())[key] });
  }
  return out;
}

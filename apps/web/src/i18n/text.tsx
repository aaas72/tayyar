"use client";

import { useMessages, type Messages } from "./index";

type Section = keyof Messages;
/** The keys of a section whose value is plain text (not a function). */
type TextKey<S extends Section> = { [K in keyof Messages[S]]: Messages[S][K] extends string ? K : never }[keyof Messages[S]];

/**
 * A dictionary text inside a server component (ADR-084): `<Text section="login" id="heading" />`.
 * It follows a language switch at once, which a text resolved on the server would not.
 */
export function Text<S extends Section>({ section, id }: { section: S; id: TextKey<S> }) {
  const m = useMessages();
  return <>{m[section][id] as string}</>;
}

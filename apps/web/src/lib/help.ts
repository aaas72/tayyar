import type { Locale } from "@tayyar/shared";
import { guide as en } from "@/i18n/help/en";
import { guide as tr } from "@/i18n/help/tr";

/**
 * The in-app user guide (`/help`): one topic per page, Markdown bodies
 * rendered by the same sanitized renderer as READMEs. One guide per language
 * (ADR-084), in `@/i18n/help/<locale>.ts`; every label and message there is
 * the one the product shows in that language, so change them together.
 * All guides have the same groups, section ids (the `/help#<id>` anchors)
 * and quick start steps.
 *
 * Writing rules for a topic: a one-line `summary`, then `###` headings for
 * the parts, numbered lists for steps, short sentences, and a `>` note for
 * the one thing people get wrong.
 */
export type HelpContext = {
  /** the address people use, e.g. https://git.example.com */
  origin: string;
  username: string;
};

export type HelpSection = { id: string; title: string; summary: string; body: (c: HelpContext) => string };
export type HelpGroup = { title: string; sections: HelpSection[] };
export type HelpGuide = {
  /** The four steps of a new user, shown on the guide's first page. */
  quickStart: { id: string; title: string; text: string }[];
  groups: HelpGroup[];
};

export const GUIDES: Record<Locale, HelpGuide> = { tr, en };

/** The Turkish (reference) guide. */
export const HELP: HelpGroup[] = tr.groups;
export const QUICK_START: HelpGuide["quickStart"] = tr.quickStart;

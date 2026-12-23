import { Fragment, type ReactNode } from "react";

/**
 * Puts React nodes into a dictionary text at its `{name}` markers (ADR-084):
 * `fill(m.code.history.byOn, { author: <b>ayse</b>, when: <RelativeTime … /> })`.
 * Each language orders the pieces its own way; a marker without a value stays
 * as written, so a missing piece is visible instead of silently dropped.
 */
export function fill(text: string, values: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{\w+\})/).map((part, i) => {
    const key = /^\{(\w+)\}$/.exec(part)?.[1];
    return key !== undefined && key in values ? <Fragment key={i}>{values[key]}</Fragment> : part;
  });
}

"use client";

import { useRef } from "react";

/**
 * Plain code editor (ADR-067 §10): a textarea that does not wrap, with
 * line numbers beside it that scroll along. No editor library; Tab moves
 * focus as everywhere else on the page.
 */
export function CodeEditor({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  const gutter = useRef<HTMLPreElement>(null);
  const count = value === "" ? 1 : value.split("\n").length;
  const rows = Math.min(Math.max(count + 1, 20), 40);
  return (
    <div className="flex min-w-0 overflow-hidden bg-canvas font-mono text-xs leading-5">
      <pre
        ref={gutter}
        aria-hidden
        className="w-12 shrink-0 select-none overflow-hidden border-r border-line-muted bg-subtle px-2 py-2 text-right text-muted"
      >
        {Array.from({ length: count }, (_, i) => i + 1).join("\n")}
      </pre>
      <textarea
        aria-label={label}
        value={value}
        rows={rows}
        wrap="off"
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        className="min-w-0 flex-1 resize-y whitespace-pre bg-canvas px-3 py-2 text-fg focus:outline-none"
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => {
          if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
        }}
      />
    </div>
  );
}

"use client";

import type { Mentionable } from "@tayyar/shared";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type TextareaHTMLAttributes } from "react";
import { Avatar } from "@/components/ui";
import { useMessages } from "@/i18n";
import { api } from "@/lib/api";

/** `@` and what follows it up to the caret, when the `@` starts a word (as the server's MENTION_PATTERN wants it). */
const TRIGGER = /(?:^|[^\p{L}\p{N}_.@/`])@([a-z0-9][a-z0-9-]{0,31})?$/iu;

/** Computed styles the mirror copies so its text wraps exactly like the textarea's. */
const MIRRORED = [
  "box-sizing",
  "width",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "letter-spacing",
  "line-height",
  "text-transform",
  "word-spacing",
  "tab-size",
] as const;

/**
 * Where the caret is, in px from the textarea's top-left corner: a hidden div
 * with the same box and font gets the text up to the caret and a marker.
 * Styles are set through CSSOM (no inline style attribute, CSP: SECURITY §7).
 */
function caretPoint(area: HTMLTextAreaElement, index: number): { top: number; left: number; lineHeight: number } {
  const css = getComputedStyle(area);
  const mirror = document.createElement("div");
  for (const p of MIRRORED) mirror.style.setProperty(p, css.getPropertyValue(p));
  mirror.style.setProperty("position", "absolute");
  mirror.style.setProperty("visibility", "hidden");
  mirror.style.setProperty("top", "0");
  mirror.style.setProperty("left", "-9999px");
  mirror.style.setProperty("white-space", "pre-wrap");
  mirror.style.setProperty("overflow-wrap", "break-word");
  mirror.textContent = area.value.slice(0, index);
  const marker = document.createElement("span");
  marker.textContent = "​";
  mirror.append(marker);
  document.body.append(mirror);
  const point = { top: marker.offsetTop - area.scrollTop, left: marker.offsetLeft - area.scrollLeft, lineHeight: Number.parseFloat(css.lineHeight) || 20 };
  mirror.remove();
  return point;
}

/** Sets a textarea's value so React's onChange (controlled fields) and the DOM (uncontrolled) both see it. */
function setValue(area: HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, value);
  area.dispatchEvent(new Event("input", { bubbles: true }));
}

type Query = { start: number; text: string };

/**
 * A Markdown textarea with `@` suggestions (ADR-070 §9): typing `@` after a
 * space or at the start lists people with a role in `repo` under the caret;
 * arrows move, Enter or Tab inserts `@username `, Escape closes. Suggestions
 * come from the server, which applies access; the field works the same
 * without them.
 */
export function MentionTextarea({ repo, className = "", onKeyDown, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { repo: string }) {
  const m = useMessages();
  const area = useRef<HTMLTextAreaElement>(null);
  const popup = useRef<HTMLUListElement>(null);
  const listId = useId();
  const [query, setQuery] = useState<Query | null>(null);
  const [items, setItems] = useState<Mentionable[]>([]);
  const [active, setActive] = useState(0);
  const cache = useRef(new Map<string, Mentionable[]>());
  const seq = useRef(0);

  const open = query !== null && items.length > 0;

  function close(): void {
    setQuery(null);
    setItems([]);
  }

  function detect(): void {
    const el = area.current;
    const m = el && el.selectionStart === el.selectionEnd ? TRIGGER.exec(el.value.slice(0, el.selectionStart)) : null;
    if (!el || !m) return close();
    const text = (m[1] ?? "").toLowerCase();
    const start = el.selectionStart - text.length - 1;
    setQuery((q) => (q?.start === start && q.text === text ? q : { start, text }));
  }

  // fetch (debounced, cached per query, stale answers ignored)
  useEffect(() => {
    if (query === null) return;
    const hit = cache.current.get(query.text);
    if (hit) {
      setItems(hit);
      setActive(0);
      return;
    }
    const n = ++seq.current;
    const timer = setTimeout(() => {
      api<Mentionable[]>(`/api/v1/repos/${repo}/mentionable?q=${encodeURIComponent(query.text)}`).then(
        (list) => {
          cache.current.set(query.text, list);
          if (n !== seq.current) return;
          setItems(list);
          setActive(0);
        },
        () => {
          if (n === seq.current) setItems([]);
        },
      );
    }, 120);
    return () => clearTimeout(timer);
  }, [query, repo]);

  // place the list under the caret
  useLayoutEffect(() => {
    const el = area.current;
    const list = popup.current;
    if (!open || !el || !list) return;
    const at = caretPoint(el, query!.start);
    const left = Math.max(0, Math.min(el.offsetLeft + at.left, el.offsetLeft + el.clientWidth - list.offsetWidth));
    list.style.setProperty("top", `${el.offsetTop + at.top + at.lineHeight + 4}px`);
    list.style.setProperty("left", `${left}px`);
  }, [open, query, items]);

  function choose(item: Mentionable): void {
    const el = area.current;
    if (!el || !query) return;
    const caret = el.selectionStart;
    const insert = `@${item.username} `;
    setValue(el, el.value.slice(0, query.start) + insert + el.value.slice(caret));
    const at = query.start + insert.length;
    el.setSelectionRange(at, at);
    el.focus();
    close();
  }

  function keyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    if (open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActive((i) => (i + step + items.length) % items.length);
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        choose(items[active]!);
        return;
      }
      if (e.key === "Escape") {
        // close the list, not the dialog or form around it
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
    }
    onKeyDown?.(e);
  }

  return (
    <div className="relative">
      <textarea
        ref={area}
        className={className}
        {...props}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        onKeyDown={keyDown}
        onInput={(e) => {
          props.onInput?.(e);
          detect();
        }}
        // caret moves (click, arrow keys outside the list) open or close the list too
        onSelect={(e) => {
          props.onSelect?.(e);
          detect();
        }}
        onBlur={(e) => {
          props.onBlur?.(e);
          close();
        }}
      />
      {open && (
        <ul
          ref={popup}
          id={listId}
          role="listbox"
          aria-label={m.ui.mention.people}
          className="absolute z-30 max-h-64 w-72 max-w-full overflow-y-auto rounded-md border border-line bg-canvas py-1 text-sm shadow-lg"
        >
          {items.map((item, i) => (
            <li
              key={item.username}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 ${i === active ? "bg-accent-emphasis text-white" : "text-fg hover:bg-subtle"}`}
              // mousedown, not click: the textarea must keep focus and caret
              onMouseDown={(e) => {
                e.preventDefault();
                choose(item);
              }}
              onMouseEnter={() => setActive(i)}
            >
              <Avatar name={item.username} />
              <span className="font-semibold">{item.username}</span>
              <span className={`truncate ${i === active ? "text-white/80" : "text-muted"}`}>{item.displayName}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

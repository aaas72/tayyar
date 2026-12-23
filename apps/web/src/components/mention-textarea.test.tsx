import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi } from "@/test-utils";
import { MentionTextarea } from "./mention-textarea";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PEOPLE = [
  { username: "mehmet", displayName: "Mehmet Kaya" },
  { username: "melis", displayName: "Melis Ak" },
];

function routes() {
  return mockApi({ "GET /api/v1/repos/ekip/web/mentionable": { status: 200, body: PEOPLE } });
}

/** Types `value` with the caret at its end. */
function type(area: HTMLElement, value: string) {
  fireEvent.input(area, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
}

function Controlled({ onValue }: { onValue: (v: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <MentionTextarea
      repo="ekip/web"
      aria-label="Yorum"
      value={value}
      onChange={(e) => {
        setValue(e.target.value);
        onValue(e.target.value);
      }}
    />
  );
}

describe("MentionTextarea (ADR-070 §9)", () => {
  it("lists people after @ and inserts the chosen one with the keyboard (controlled field)", async () => {
    const calls = routes();
    const onValue = vi.fn();
    render(<Controlled onValue={onValue} />);
    const area = screen.getByLabelText("Yorum") as HTMLTextAreaElement;
    type(area, "Merhaba @me");
    const list = await screen.findByRole("listbox", { name: "Bahsedilebilecek kişiler" });
    expect(calls.at(-1)?.url).toBe("/api/v1/repos/ekip/web/mentionable?q=me");
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["MEmehmetMehmet Kaya", "MEmelisMelis Ak"]); // avatar initials first
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");
    expect(area.getAttribute("aria-controls")).toBe(list.id);
    expect(area.getAttribute("aria-activedescendant")).toBe(options[0]!.id);

    fireEvent.keyDown(area, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[1]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(area, { key: "ArrowDown" }); // wraps
    fireEvent.keyDown(area, { key: "ArrowUp" });
    fireEvent.keyDown(area, { key: "Enter" });
    await waitFor(() => expect(area.value).toBe("Merhaba @melis "));
    expect(onValue).toHaveBeenLastCalledWith("Merhaba @melis ");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("works on an uncontrolled field with the mouse, keeping the text after the caret", async () => {
    routes();
    render(<MentionTextarea repo="ekip/web" aria-label="Açıklama" name="body" defaultValue="" />);
    const area = screen.getByLabelText("Açıklama") as HTMLTextAreaElement;
    fireEvent.input(area, { target: { value: "@ sonra", selectionStart: 1, selectionEnd: 1 } });
    await screen.findByRole("listbox");
    fireEvent.mouseDown(screen.getByText("mehmet"));
    expect(area.value).toBe("@mehmet  sonra");
    expect(area.selectionStart).toBe("@mehmet ".length);
  });

  it("Escape closes the list without reaching the form; Enter then types a newline as usual", async () => {
    routes();
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <MentionTextarea repo="ekip/web" aria-label="Yorum" defaultValue="" />
      </div>,
    );
    const area = screen.getByLabelText("Yorum");
    type(area, "@m");
    await screen.findByRole("listbox");
    fireEvent.keyDown(area, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(outer).not.toHaveBeenCalled();
    const enter = fireEvent.keyDown(area, { key: "Enter" });
    expect(enter).toBe(true); // not prevented
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("does not ask inside words or e-mail addresses, nor show an empty list", async () => {
    const calls = mockApi({ "GET /api/v1/repos/ekip/web/mentionable": { status: 200, body: [] } });
    render(<MentionTextarea repo="ekip/web" aria-label="Yorum" defaultValue="" />);
    const area = screen.getByLabelText("Yorum");
    type(area, "ayse@firma");
    type(area, "`@kod");
    await new Promise((r) => setTimeout(r, 200));
    expect(calls).toHaveLength(0);
    type(area, "selam @zz");
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

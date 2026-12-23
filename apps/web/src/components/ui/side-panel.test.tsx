import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SidePanel } from "./side-panel";

afterEach(cleanup);

function Harness({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Aç
      </button>
      {open && (
        // a new onClose on every render, as callers write it
        <SidePanel title="Yeni kullanıcı" onClose={() => (onClose(), setOpen(false))}>
          <input aria-label="Ad" value={text} onChange={(e) => setText(e.target.value)} />
          <input aria-label="E-posta" />
        </SidePanel>
      )}
    </>
  );
}

/** ADR-055 §3: the panel is a modal dialog; focus starts on the first field and returns afterwards. */
describe("SidePanel", () => {
  it("focuses the first field (not the close button), keeps focus across re-renders, closes on Escape and restores focus", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const opener = screen.getByRole("button", { name: "Aç" });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole("dialog", { name: "Yeni kullanıcı" }).getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("Ad"));
    screen.getByLabelText("E-posta").focus();
    fireEvent.change(screen.getByLabelText("Ad"), { target: { value: "a" } }); // parent re-renders
    expect(document.activeElement).toBe(screen.getByLabelText("E-posta"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("closes from the close button and the backdrop", () => {
    const onClose = vi.fn();
    const { container } = render(<Harness onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Aç" }));
    fireEvent.click(screen.getByRole("button", { name: "Kapat" }));
    fireEvent.click(screen.getByRole("button", { name: "Aç" }));
    fireEvent.click(container.ownerDocument.querySelector('[role=dialog] > [aria-hidden="true"]')!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

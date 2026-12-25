// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePolling } from "./use-polling";

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("usePolling", () => {
  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
  });

  it("polls on interval while visible and stops while hidden", () => {
    vi.useFakeTimers();
    const load = vi.fn();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });

    const { unmount } = renderHook(() => usePolling(load, 1000, true));

    vi.advanceTimersByTime(2500);
    expect(load).toHaveBeenCalledTimes(2);

    setVisibility("hidden");
    vi.advanceTimersByTime(5000);
    expect(load).toHaveBeenCalledTimes(2);

    unmount();
  });

  it("calls load immediately when the tab becomes visible again", () => {
    vi.useFakeTimers();
    const load = vi.fn();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });

    renderHook(() => usePolling(load, 1000, true));
    vi.advanceTimersByTime(3000);
    expect(load).not.toHaveBeenCalled();

    setVisibility("visible");
    expect(load).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not poll or react to visibilitychange when disabled", () => {
    vi.useFakeTimers();
    const load = vi.fn();

    renderHook(() => usePolling(load, 1000, false));
    vi.advanceTimersByTime(5000);
    setVisibility("hidden");
    setVisibility("visible");

    expect(load).not.toHaveBeenCalled();
  });
});

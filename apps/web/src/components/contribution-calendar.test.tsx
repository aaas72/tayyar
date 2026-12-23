import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ContributionCalendar, calendarWeeks, cellTitle, heatLevel, monthLabels, moveSelection } from "./contribution-calendar";

afterEach(cleanup);

/** ADR-047 §5, §7: weeks, levels, month labels, what screen readers get. */
describe("contribution calendar", () => {
  it("levels: 0 for none, then four steps up to the busiest day", () => {
    expect(heatLevel(0, 8)).toBe(0);
    expect(heatLevel(1, 8)).toBe(1);
    expect(heatLevel(2, 8)).toBe(1);
    expect(heatLevel(3, 8)).toBe(2);
    expect(heatLevel(6, 8)).toBe(3);
    expect(heatLevel(8, 8)).toBe(4);
    expect(heatLevel(1, 1)).toBe(4);
    expect(heatLevel(3, 0)).toBe(0);
  });

  it("53 Monday-first weeks; the last one stops today", () => {
    const sunday = calendarWeeks("2025-12-01", "2026-12-06", []);
    expect(sunday).toHaveLength(53);
    expect(sunday[0]![0]!.date).toBe("2025-12-01");
    expect(sunday.at(-1)).toHaveLength(7);
    const wednesday = calendarWeeks("2025-12-01", "2026-12-02", []);
    expect(wednesday.at(-1)!.map((c) => c.date)).toEqual(["2026-11-30", "2026-12-01", "2026-12-02"]);
  });

  it("counts land on their day with their level; month names over the weeks where months begin", () => {
    const weeks = calendarWeeks("2025-12-01", "2026-12-06", [
      { date: "2026-01-01", count: 2 },
      { date: "2026-12-06", count: 8 },
    ]);
    const cells = weeks.flat();
    expect(cells.find((c) => c.date === "2026-01-01")).toEqual({ date: "2026-01-01", count: 2, level: 1 });
    expect(cells.at(-1)).toEqual({ date: "2026-12-06", count: 8, level: 4 });
    const labels = monthLabels(weeks);
    expect(labels[0]).toBe("Ara");
    expect(labels.filter(Boolean)).toEqual(["Ara", "Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"]);
  });

  it("day titles in Turkish", () => {
    expect(cellTitle({ date: "2026-12-06", count: 3, level: 2 })).toBe("6 Aralık 2026 Pazar · 3 katkı");
    expect(cellTitle({ date: "2026-12-06", count: 0, level: 0 })).toBe("6 Aralık 2026 Pazar · katkı yok");
  });

  it("arrow keys: up and down a day, sideways a week, Home and End; clamped at the ends", () => {
    expect(moveSelection("ArrowDown", 10, 371)).toBe(11);
    expect(moveSelection("ArrowUp", 10, 371)).toBe(9);
    expect(moveSelection("ArrowLeft", 10, 371)).toBe(3);
    expect(moveSelection("ArrowRight", 10, 371)).toBe(17);
    expect(moveSelection("ArrowLeft", 3, 371)).toBe(0);
    expect(moveSelection("ArrowRight", 368, 371)).toBe(370);
    expect(moveSelection("Home", 200, 371)).toBe(0);
    expect(moveSelection("End", 0, 371)).toBe(370);
    expect(moveSelection("a", 5, 371)).toBeNull();
  });

  const days = [
    { date: "2026-11-29", count: 1 },
    { date: "2026-12-06", count: 5 },
  ];

  it("fills a 53-column grid, one square per day; today is selected and written below", () => {
    render(<ContributionCalendar from="2025-12-01" to="2026-12-06" days={days} total={6} />);
    const group = screen.getByRole("group", { name: "6 katkı, son bir yılda" });
    expect(group.getAttribute("tabindex")).toBe("0");
    const squares = group.querySelectorAll("[data-date]");
    expect(squares).toHaveLength(371);
    expect(group.querySelector('[data-date="2026-12-06"]')?.getAttribute("data-level")).toBe("4");
    expect(group.querySelector('[data-date="2026-12-05"]')?.getAttribute("data-level")).toBe("0");
    expect(screen.getByRole("status").textContent).toBe("6 Aralık 2026 Pazar · 5 katkı");
    expect(screen.getByText("Yalnızca erişebildiğiniz repolar sayılır")).toBeTruthy();
  });

  it("keyboard and mouse move the selection; today keeps its own mark", () => {
    render(<ContributionCalendar from="2025-12-01" to="2026-12-06" days={days} total={6} />);
    const group = screen.getByRole("group", { name: "6 katkı, son bir yılda" });
    const status = screen.getByRole("status");
    fireEvent.keyDown(group, { key: "ArrowLeft" });
    expect(status.textContent).toBe("29 Kasım 2026 Pazar · 1 katkı");
    fireEvent.keyDown(group, { key: "ArrowUp" });
    expect(status.textContent).toBe("28 Kasım 2026 Cumartesi · katkı yok");
    fireEvent.keyDown(group, { key: "Home" });
    expect(status.textContent).toBe("1 Aralık 2025 Pazartesi · katkı yok");
    fireEvent.click(group.querySelector('[data-date="2026-11-29"]')!);
    expect(status.textContent).toBe("29 Kasım 2026 Pazar · 1 katkı");
    expect(group.querySelector('[data-date="2026-11-29"]')!.className).toContain("outline-brand");
    expect(group.querySelector('[data-date="2026-12-06"]')!.className).toContain("outline-fg");
  });
});

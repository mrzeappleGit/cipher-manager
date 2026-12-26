import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newestFirst, plan, ProjectHouse } from "./ProjectHouse";

afterEach(cleanup);
const now = Date.parse("2026-01-20T12:00:00Z");
const day = 86_400_000;
const sessions = (n: number) => newestFirst(Array.from({ length: n }, (_, i) => ({ id: `s${i}`, title: `Session ${i}`, firstPrompt: "", startTime: new Date(now - i * day).toISOString(), endTime: null })));
const count = (d: string | null | undefined) => (d ?? "").split("Z").length - 1;

describe("the building of a project", () => {
  it.each([[1, 368, 8, 1200], [2, 368, 8, 1200], [6, 368, 8, 1200], [7, 368, 8, 1200], [14, 368, 8, 1200], [118, 368, 8, 1200], [412, 368, 8, 1200], [1300, 368, 8, 1200], [118, 280, 6, 1200], [118, 350, 16, 300], [412, 350, 16, 300]])("has room for %i sessions, %i wide", (n, width, per, high) => {
    const { at, w, h, height } = plan(n, width, { per, high });
    expect(height).toBeLessThanOrEqual(high);
    const places = Array.from({ length: n }, (_, i) => at(i));
    // Every one has a place of its own, from the upper left to the lower right, inside the walls and over the door.
    expect(new Set(places.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`)).size).toBe(n);
    places.forEach((p, i) => {
      if (i) expect(p.y > places[i - 1].y || p.x >= places[i - 1].x + w).toBe(true);
      expect(p.x).toBeGreaterThan(0);
      expect(p.x + w).toBeLessThan(width);
      expect(p.y + h).toBeLessThan(height - 40);
    });
  });

  it("lights the sessions of the last 7 days, opens one and says which one is pointed at", () => {
    const [onPick, onOver] = [vi.fn(), vi.fn()];
    const { container, getByText } = render(<ProjectHouse sessions={sessions(30)} now={now} width={368} onPick={onPick} onOver={onOver} over="s4" />);
    const lit = [...container.querySelectorAll(".lit")].reduce((sum, p) => sum + count(p.getAttribute("d")), 0);
    expect(lit).toBe(7);
    expect(count(container.querySelector(".dark")!.getAttribute("d"))).toBe(23);
    getByText("The 7 of the last 7 days are lit.");
    expect(container.querySelectorAll(".frame")).toHaveLength(2);
    const windows = container.querySelectorAll("rect");
    expect(windows).toHaveLength(30);
    fireEvent.pointerEnter(windows[3]);
    expect(onOver).toHaveBeenLastCalledWith("s3");
    fireEvent.click(windows[29]);
    expect(onPick).toHaveBeenCalledWith("s29");
  });

  it("stands dark without a session", () => {
    const { container, getByText } = render(<ProjectHouse sessions={[]} now={now} width={368} />);
    getByText("0 sessions");
    expect(container.querySelector(".lit, .frame")?.getAttribute("d") ?? "").toBe("");
  });
});

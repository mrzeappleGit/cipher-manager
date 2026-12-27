import "@testing-library/jest-dom/vitest";
import { cleanup, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { MapCity, MapKey, timeMarks, type House, type MapCityProps } from "./MapCity";
import type { GraphEdge } from "../lib/continuity/knowledgeGraph";
import type { Lot } from "../lib/city";

vi.mock("../lib/missions", () => ({ useMissions: () => [] }));
afterEach(cleanup);

const HOUR = 3_600_000, now = new Date(2026, 11, 22, 10, 40).getTime();
const names = ["Garden", "Clips", "Studio"];
const lots: Lot[] = names.map((name, i) => ({ id: `p${i}`, name, all: 5 + i * 20, lit: 1 + i, needs: i === 1 ? 2 : 0, running: false }));
const houses = new Map(names.map((label, i): [string, House] => [`p${i}`, { id: `p${i}`, label, count: i, note: `${i} open`, attention: i === 1, current: i === 2, past: 0 } as unknown as House]));
const edge = (from: string, to: string, kind: GraphEdge["kind"], label = ""): GraphEdge => ({ from, to, kind, label }) as unknown as GraphEdge;
const edges = [edge("p2", "p1", "saved"), edge("p1", "p0", "depends", "Possible dependency"), edge("p2", "p0", "ai")];
const show = (over: Partial<MapCityProps> = {}) => {
  const onPick = vi.fn(), move = vi.fn();
  const view = render(<MemoryRouter initialEntries={["/map"]}><MapCity lots={lots} houses={houses} edges={edges} lit={(e) => e.from === "p2"} chosen="p2" onPick={onPick}
    time={{ ticks: [now - 50 * HOUR, now - 30 * HOUR, now - HOUR], now, move }} {...over} /></MemoryRouter>);
  return { onPick, move, ...view };
};
const options = () => screen.getAllByRole("option");
const option = (name: RegExp) => screen.getByRole("option", { name });

it("names each cartridge and its project status", () => {
  show();
  expect(option(/^Clips/)).toHaveAccessibleName("Clips, 1 open, 2 need you, blocked or waiting");
  expect(option(/^Studio/)).toHaveAccessibleName("Studio, 2 open, working on");
  expect(option(/^Studio/)).toHaveAttribute("aria-selected", "true");
});

it("is one stop for the keyboard: arrows go from project to project, Enter chooses", () => {
  const { onPick } = show();
  expect(options().filter((o) => o.tabIndex === 0)).toEqual([option(/^Studio/)]);
  option(/^Studio/).focus();
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(options()[0]).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(options()[1]).toHaveFocus();
  expect(onPick).not.toHaveBeenCalled();
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  expect(onPick).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  expect(options()[2]).toHaveFocus();
  expect(screen.getByRole("listbox").querySelectorAll('[tabindex="0"]')).toHaveLength(1);
});

it("draws every kind of link with its own pattern, reads it aloud, and explains only what is there", () => {
  const { container } = show();
  const drawn = [...container.querySelectorAll("[data-kind]")].map((p) => [p.getAttribute("data-kind"), p.getAttribute("stroke-dasharray")]);
  expect(drawn).toEqual(expect.arrayContaining([["saved", null], ["depends", null], ["ai", "1 6"]]));
  expect(within(screen.getByRole("list", { name: "Links on the map" })).getAllByRole("listitem").map((l) => l.textContent)).toEqual([
    "Studio is linked to Clips", "Clips possibly depends on Garden", "Studio is an AI match for Garden"]);
  cleanup();
  render(<MapKey houses={[]} edges={[edges[0]]} />);
  expect(screen.getAllByRole("listitem").map((l) => l.textContent)).toEqual(["Saved link"]);
});

it("groups linked cartridges on request and keeps the selected project", () => {
  show({ links: [["p0", "p2"]] });
  const row = options();
  expect(Math.abs(row.indexOf(option(/^Studio/)) - row.indexOf(option(/^Garden/)))).toBe(1);
  expect(option(/^Studio/)).toHaveAttribute("aria-selected", "true");
  expect(option(/^Studio/).querySelector("svg .count")).toHaveTextContent("3 sessions");
});

it("scrubs from the left edge of the paper inset, not the viewport", () => {
  const { move } = show();
  const track = screen.getByLabelText("Work timeline").parentElement!;
  vi.spyOn(track, "getBoundingClientRect").mockReturnValue(new DOMRect(260, 0, 920, 48));
  fireEvent.pointerDown(track, { button: 0, pointerId: 1, clientX: 278 });
  expect(move).toHaveBeenLastCalledWith(0);
});

it("moves through time from one recorded moment to the next and back to now", () => {
  const { move, rerender } = show();
  const line = screen.getByLabelText("Work timeline");
  expect(line).toHaveAttribute("aria-valuetext", "Live");
  fireEvent.change(line, { target: { value: "1" } });
  expect(move).toHaveBeenLastCalledWith(1);
  rerender(<MemoryRouter initialEntries={["/map"]}><MapCity lots={lots} houses={houses} time={{ ticks: [now - 50 * HOUR, now - 30 * HOUR, now - HOUR], at: now - 30 * HOUR, now, move }} /></MemoryRouter>);
  expect(line).toHaveValue("1");
  expect(line.getAttribute("aria-valuetext")).toMatch(/Dec 21/);
  // The past hides live notifications.
  expect(option(/^Clips/)).not.toHaveAccessibleName(/need you/);
  fireEvent.click(screen.getByRole("button", { name: "Live" }));
  expect(move).toHaveBeenLastCalledWith(3);
});

it("zooms with the buttons, the keys and Ctrl and the wheel, never with the wheel alone", () => {
  const many = Array.from({ length: 24 }, (_, i): Lot => ({ id: `q${i}`, name: `project-${i}`, all: 4 + i * 3, lit: 1, needs: 0, running: false }));
  const { container } = show({ lots: many, houses: new Map(), edges: [], chosen: "q23" });
  const wide = () => options().reduce((n, o) => n + parseFloat(o.style.width), 0);
  const whole = wide(), picture = container.querySelector(".map-city")!;
  const button = (name: string) => screen.getByRole("button", { name });
  expect(button("Zoom out")).toBeDisabled();
  fireEvent.click(button("Zoom in"));
  expect(wide()).toBeGreaterThan(whole * 1.2);
  fireEvent.click(button("Fit map"));
  expect(wide()).toBeCloseTo(whole);
  options()[0].focus();
  fireEvent.keyDown(document.activeElement!, { key: "+" });
  expect(wide()).toBeGreaterThan(whole * 1.2);
  fireEvent.keyDown(document.activeElement!, { key: "0" });
  expect(wide()).toBeCloseTo(whole);
  const plain = createEvent.wheel(picture, { deltaY: -100 });
  fireEvent(picture, plain);
  expect(plain.defaultPrevented).toBe(false);
  expect(wide()).toBeCloseTo(whole);
  const pinch = createEvent.wheel(picture, { deltaY: -100 });
  Object.defineProperty(pinch, "ctrlKey", { value: true }); // happy-dom's wheel event has no keys
  fireEvent(picture, pinch);
  expect(pinch.defaultPrevented).toBe(true);
  expect(wide()).toBeGreaterThan(whole);
});

it("leaves the page empty state unobstructed when there are no projects", () => {
  const { container } = render(<MemoryRouter initialEntries={["/map"]}><MapCity /></MemoryRouter>);
  expect(container.querySelector(".map-shelf")).toBeNull();
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.queryByLabelText("Work timeline")).toBeNull();
});

it("rules the time scale by hours on a short stretch and by days on a long one",()=>{
  const from=new Date(2026,11,21,9,30).getTime();
  const hours=timeMarks(from,from+8*3600000,900);
  expect(hours.map(m=>m.text)).toEqual(["10 AM","11 AM","12 PM","1 PM","2 PM","3 PM","4 PM","5 PM"]);
  const days=timeMarks(from,from+10*86400000,900);
  expect(days).toHaveLength(10);
  expect(days[0]).toEqual({at:new Date(2026,11,22).getTime(),text:"Dec 22"});
  const narrow=timeMarks(from,from+30*86400000,300).filter(m=>m.text);
  expect(narrow.length).toBeLessThanOrEqual(5);
  expect(timeMarks(from,from,900)).toEqual([]);
});

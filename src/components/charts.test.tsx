import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { DayUsage } from "../types";
import { StreetUnit, TokenStreet, TokenWeeks, useStreet } from "./charts";

afterEach(cleanup);

const now = new Date(2026, 11, 22, 21);
const used = (day: string, output: number): DayUsage => ({ day, messageCount: 3, costUsd: 0, tokens: { input: 0, output, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 } });
const Street = ({ days, weeks = 4 }: { days: DayUsage[]; weeks?: number }) => {
  const street = useStreet(days, { weeks, now, width: weeks === 2 ? 350 : 1344, high: 290 });
  return <><StreetUnit of={street} /><TokenStreet of={street} /></>;
};
const lit = () => [...document.querySelectorAll(".lit")].map((p) => p.getAttribute("d")!.split("M").length - 1);

it("draws one tower a day with its windows, and a fence for a day with nothing", () => {
  render(<Street days={[used("2026-12-20", 2_600_000), used("2026-12-21", 900_000), used("2026-12-22", 1_400_000)]} />);
  screen.getByText("In millions per day. One lit window is 50K tokens, a line marks every 500K");
  expect(lit()).toEqual([52, 18, 28]);
  expect(document.querySelectorAll(".fence")).toHaveLength(25);
});

it("is one stop for the keyboard, and every day can be read there", () => {
  render(<Street days={[used("2026-12-21", 900_000), used("2026-12-22", 1_400_000), used("2026-12-23", 100_000)]} weeks={2} />);
  const street = screen.getByRole("slider", { name: "Tokens per day" });
  // What is filed under a later UTC day is still today's.
  expect(street.getAttribute("aria-valuetext")).toBe("Tue, Dec 22, today so far: 1.5M tokens, 6 messages");
  fireEvent.focus(street);
  fireEvent.keyDown(street, { key: "ArrowLeft" });
  expect(street.getAttribute("aria-valuetext")).toBe("Mon, Dec 21: 900K tokens, 3 messages");
  fireEvent.keyDown(street, { key: "Home" });
  expect(street.getAttribute("aria-valuetext")).toBe("Wed, Dec 9: no activity");
  fireEvent.keyDown(street, { key: "ArrowLeft" });
  expect(street.getAttribute("aria-valuenow")).toBe("1");
});

it("chooses a week, from the first one with anything in it", () => {
  render(<TokenWeeks days={[used("2026-12-01", 5_000_000), used("2026-12-21", 1_000_000)]} now={now} width={658} />);
  const weeks = screen.getByRole("slider", { name: "Tokens per week" });
  expect(weeks.getAttribute("aria-valuemax")).toBe("4");
  expect(weeks.getAttribute("aria-valuetext")).toBe("Dec 20 to today: 1.0M tokens, 3 messages. Mon 1.0M");
  fireEvent.focus(weeks);
  fireEvent.keyDown(weeks, { key: "Home" });
  expect(weeks.getAttribute("aria-valuetext")).toBe("Nov 29 to Dec 5: 5.0M tokens, 3 messages. Tue 5.0M");
  screen.getByText("tokens, 3 messages");
});

it("names the year under a long row of weeks", () => {
  render(<TokenWeeks days={[used("2025-08-12", 5_000_000), used("2026-12-21", 1_000_000)]} now={now} width={658} />);
  expect([...document.querySelectorAll(".weekday")].map((t) => t.textContent)).toEqual(["Sep", "Nov", "2026", "Mar", "May", "Jul", "Sep", "Nov"]);
});

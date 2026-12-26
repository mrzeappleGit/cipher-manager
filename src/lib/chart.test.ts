import { describe, expect, it } from "vitest";
import { dayRange, hourOf, lastDays, mergeSpans } from "./chart";

describe("the days", () => {
  it("lists days with today last, over the end of a month", () => {
    expect(lastDays(3, new Date(2027, 0, 1, 23, 30))).toEqual(["2026-12-30", "2026-12-31", "2027-01-01"]);
  });
});

describe("the day", () => {
  it("shows 8 AM to 6 PM and stretches for meetings and the time now", () => {
    expect(dayRange([])).toEqual([8, 18]);
    expect(dayRange([{ start: 6.75, end: 7.5 }, { start: 19, end: 20.25 }])).toEqual([6, 21]);
    expect(dayRange([], 22.4)).toEqual([8, 23]);
    expect(dayRange([{ start: 22, end: 25 }])).toEqual([8, 24]);
  });

  it("reads the clock, also on the days the clocks change", () => {
    for (let d = 1; d <= 366; d++) expect(hourOf(new Date(2027, 0, d, 15, 30), new Date(2027, 0, d, 9))).toBe(15.5);
    expect(hourOf(new Date(2027, 0, 2, 1), new Date(2027, 0, 1, 20))).toBe(25);
  });

  it("joins meetings that overlap or touch", () => {
    expect(mergeSpans([{ start: 11, end: 12 }, { start: 9, end: 10 }, { start: 9.5, end: 10.5 }, { start: 10.5, end: 11 }])).toEqual([{ start: 9, end: 12 }]);
  });
});

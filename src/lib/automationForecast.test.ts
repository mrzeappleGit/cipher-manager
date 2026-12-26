import { describe, expect, it } from "vitest";
import type { Automation } from "./automations";
import { nextAutomationRun } from "./automationForecast";

const monday = new Date(2026, 10, 2, 9, 30, 15);
const schedule = (patch: Partial<Automation> = {}): Automation => ({
  id: "au-1", name: "Morning brief", prompt: "Prepare a brief", time: "10:00", enabled: true, lastRun: null, ...patch,
});
const sameTime = (actual: Date | null, expected: Date) => expect(actual?.getTime()).toBe(expected.getTime());

describe("next automation run forecast", () => {
  it("forecasts the upcoming local slot and catches up an overdue in-app schedule", () => {
    sameTime(nextAutomationRun(schedule(), monday), new Date(2026, 10, 2, 10));
    sameTime(nextAutomationRun(schedule({ time: "09:00" }), monday), monday);
  });

  it("moves an already-run schedule to the next eligible weekday", () => {
    sameTime(nextAutomationRun(schedule({ lastRun: monday.toDateString(), days: [1, 3] }), monday), new Date(2026, 10, 4, 10));
  });

  it("finds the next selected day across a week boundary without changing the supplied clock", () => {
    const before = monday.getTime();
    sameTime(nextAutomationRun(schedule({ days: [0] }), monday), new Date(2026, 10, 8, 10));
    expect(monday.getTime()).toBe(before);
  });

  it.each([
    { enabled: false }, { time: "25:00" }, { time: "9:30" }, { time: "09:NaN" },
    { days: [] }, { days: [7] }, { days: [1, 2.5] },
  ])("does not invent a next run for disabled or invalid schedules (%#)", (patch) => {
    expect(nextAutomationRun(schedule(patch), monday)).toBeNull();
  });

  it("forecasts today's actual retry deadline rather than an immediate overdue launch", () => {
    const retry = new Date(2026, 10, 2, 9, 45);
    sameTime(nextAutomationRun(schedule({ time: "09:00", fail: {
      day: monday.toDateString(), count: 1, next: retry.getTime(), error: "CLI missing",
    } }), monday), retry);
  });

  it("keeps the configured time when a retry deadline precedes today's slot", () => {
    sameTime(nextAutomationRun(schedule({ fail: {
      day: monday.toDateString(), count: 2, next: new Date(2026, 10, 2, 9, 45).getTime(), error: "CLI missing",
    } }), monday), new Date(2026, 10, 2, 10));
  });

  it("parks after the third failure until the next eligible scheduled day", () => {
    sameTime(nextAutomationRun(schedule({ time: "09:00", days: [1, 2], fail: {
      day: monday.toDateString(), count: 3, next: monday.getTime(), error: "CLI missing",
    } }), monday), new Date(2026, 10, 3, 9));
  });

  it("forgets stale backoff on a new local day", () => {
    sameTime(nextAutomationRun(schedule({ time: "09:00", fail: {
      day: "Sun Nov 01 2026", count: 3, next: new Date(2026, 10, 9).getTime(), error: "Old error",
    } }), monday), monday);
  });

  it("clears today's backoff at midnight instead of carrying it onto tomorrow's schedule", () => {
    const late = new Date(2026, 10, 2, 23, 59);
    sameTime(nextAutomationRun(schedule({ time: "00:00", fail: {
      day: late.toDateString(), count: 1, next: new Date(2026, 10, 3, 0, 4).getTime(), error: "Busy",
    } }), late), new Date(2026, 10, 3, 0));
  });

  it("forecasts a system schedule's next configured slot without applying the in-app catch-up or backoff", () => {
    sameTime(nextAutomationRun(schedule({ system: true, time: "09:00", fail: {
      day: monday.toDateString(), count: 3, next: monday.getTime(), error: "Manual failure",
    } }), monday), new Date(2026, 10, 3, 9));
    sameTime(nextAutomationRun(schedule({ system: true, lastRun: monday.toDateString() }), monday), new Date(2026, 10, 2, 10));
  });

  it("rejects an invalid supplied clock", () => {
    expect(nextAutomationRun(schedule(), new Date(NaN))).toBeNull();
  });
});

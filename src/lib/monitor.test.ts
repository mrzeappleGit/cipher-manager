import { expect, it } from "vitest";
import { currentLimits, monitorUsage, type MonitorProvider } from "./monitor";

it("excludes expired limits and out-of-range history without turning unknown costs into zero", () => {
  const now = new Date(2026, 8, 13, 12);
  const p: MonitorProvider = {
    id: "chatgpt", name: "Codex", subtitle: "", installed: true, total: 50, cost: 0.5,
    tokens_complete: true, models: [], updated_at: now.toISOString(),
    source: "Local", source_updated_at: null, messages: [], limits_message: null,
    limits: { fetched_at: now.toISOString(), session: { label: "Session", percent: 30, resets_at: new Date(+now + 1000).toISOString() },
      weekly: { label: "Weekly", percent: 80, resets_at: now.toISOString() }, scoped: [] },
    history: [
      { day: "2026-09-06", total: 999, cost: 9, tokens_complete: true, models: [] },
      { day: "2026-09-07", total: 20, cost: null, tokens_complete: false, models: [{ model: "test", total: 20, cost: null }] },
      { day: "2026-09-13", total: 50, cost: 0.5, tokens_complete: true, models: [{ model: "test", total: 50, cost: 0.5 }] },
      { day: "2026-09-14", total: 999, cost: 9, tokens_complete: true, models: [] },
    ],
  };
  expect(currentLimits(p, now).map((w) => w.label)).toEqual(["Session"]);
  expect(currentLimits(p, new Date(+now + 15 * 60_000))).toEqual([]);
  expect(currentLimits(p, new Date(+now - 1))).toEqual([]);
  expect(monitorUsage(p, "today", now).total).toBe(50);
  const week = monitorUsage(p, "week", now);
  expect(week).toMatchObject({ total: 70, cost: null, tokens_complete: false, models: [{ model: "test", total: 70, cost: null }] });
  p.history = [];
  expect(monitorUsage(p, "week", now).cost).toBeNull();
  expect(monitorUsage(p, "today", new Date(2026, 8, 14, 12))).toMatchObject({ total: 0, cost: null, tokens_complete: false });
});

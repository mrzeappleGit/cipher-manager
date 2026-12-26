import { expect, it, vi } from "vitest";
import type { ProjectSummary } from "../types";

vi.mock("../api", () => ({ dataMode: async () => "tauri", isTauri: () => false, isSnapshot: () => false, isWebServer: () => false, api: { loadAppState: async () => null, saveAppState: async () => {} } }));
import { cityOf, projectOf, recentSessions } from "./cityData";

const now = Date.parse("2026-12-22T10:40:00Z");
const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
const project = (name: string, sessionCount: number, times: number[] | undefined, path = `D:\\work\\${name}`) =>
  ({ id: name, name, path, sessionCount, lastActivity: times?.length ? ago(times[0]) : null, sessionTimes: times?.map(ago) }) as unknown as ProjectSummary;

it("counts the sessions of the last 7 days, and one for an older server", () => {
  expect(recentSessions(project("a", 9, [0.1, 3, 6.9, 7.1, 20]), now)).toBe(3);
  expect(recentSessions({ lastActivity: ago(2) }, now)).toBe(1);
  expect(recentSessions({ lastActivity: ago(9) }, now)).toBe(0);
  expect(recentSessions({ lastActivity: null }, now)).toBe(0);
});

it("finds the project of a folder: the innermost one, however its path is written", () => {
  const list = [{ path: "D:\\work\\app" }, { path: "D:/work/app/packages/ui/" }, { path: "D:\\work\\application" }];
  expect(projectOf(list, "d:/Work/app/src")).toBe(list[0]);
  expect(projectOf(list, "D:\\work\\app\\packages\\ui\\lib")).toBe(list[1]);
  expect(projectOf(list, "D:\\work\\application")).toBe(list[2]);
  expect(projectOf(list, "D:\\elsewhere")).toBeUndefined();
  expect(projectOf(list, null)).toBeUndefined();
});

it("lights a window for every recent session, marks what waits, and keeps quiet projects dark", () => {
  const quiet = Array.from({ length: 30 }, (_, i) => project(`old-${i}`, i + 1, [40]));
  const city = cityOf([project("live", 40, [0, 1, 2]), project("waiting", 5, [12]), ...quiet], {
    now, needs: [{ cwd: "D:\\work\\waiting\\src" }, { cwd: "D:\\work\\waiting" }, { cwd: "D:\\nowhere" }] as never, running: [{ cwd: "D:/work/live" }],
  });
  expect(city.sessions).toBe(3);
  expect(city.quiet).toBe(31);
  expect(city.lots.slice(0, 2)).toEqual([
    { id: "live", name: "live", all: 40, lit: 3, needs: 0, running: true },
    { id: "waiting", name: "waiting", all: 5, lit: 0, needs: 2, running: false },
  ]);
  // Two live ones leave room: the largest quiet projects stand between them, the rest behind.
  expect(city.lots).toHaveLength(14);
  expect(city.lots[2].name).toBe("old-29");
  expect(city.behind).toBe(18);
  expect(cityOf([], { now })).toEqual({ lots: [], behind: 0, quiet: 0, sessions: 0 });
});

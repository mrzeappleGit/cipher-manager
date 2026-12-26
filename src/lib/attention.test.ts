import { describe, expect, it } from "vitest";
import { deriveAttention, visibleAttention } from "./attention";

const now = new Date("2026-11-01T10:00:00Z");
const mission = { id: "m1", title: "Prepare project review", status: "review", updatedAt: now.toISOString(), runs: [] };

describe("workspace attention", () => {
  it("links review and blocked work to its actual mission", () => {
    const items = deriveAttention({ missions: [mission], jobs: [], live: false, now });
    expect(items).toHaveLength(1);
    expect(items[0].href).toBe("/missions/m1");
    expect(items[0].title).toBe(mission.title);
    expect(items[0].detail).toContain("review");
  });
  it("never creates calendar priorities from unavailable or fictional sources", () => {
    const tasks = [{ id: "t", title: "Fictional overdue task", due: "2026-10-20", href: "/deck" }];
    expect(deriveAttention({ missions: [], jobs: [], live: false, tasks, now })).toEqual([]);
    expect(deriveAttention({ missions: [], jobs: [], live: true, tasks, now })).toMatchObject([{ title: "Fictional overdue task", tone: "bad" }]);
  });
  it("dismisses the current state and resurfaces a changed state", () => {
    const before = deriveAttention({ missions: [mission], jobs: [], live: false, now });
    expect(visibleAttention(before, [before[0].id])).toEqual([]);
    const after = deriveAttention({ missions: [{ ...mission, status: "blocked" }], jobs: [], live: false, now });
    expect(visibleAttention(after, [before[0].id])).toHaveLength(1);
  });
});

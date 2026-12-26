import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDate, formatDateTime, formatDay, formatRelative, prettyModel } from "./format";

it("tells models of one maker apart", () => {
  expect(["claude-opus-4-8", "claude-3-5-sonnet-20241022", "claude-fable-5-2", "us.anthropic.claude-haiku-5-5"].map(prettyModel)).toEqual(["Opus 4.8", "Sonnet 3.5", "Fable 5.2", "Haiku 5.5"]);
  expect(["gpt-6.3-astra", "gpt-6.2-astra", "gemini-4-neon", "<synthetic>", ""].map(prettyModel)).toEqual(["GPT 6.3 Astra", "GPT 6.2 Astra", "Gemini 4 Neon", "<synthetic>", "Unknown"]);
});

describe("dates and times", () => {
  beforeEach(() => void vi.useFakeTimers({ now: new Date(2026, 11, 22, 14, 30) }));
  afterEach(() => void vi.useRealTimers());
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

  it("says how long ago in one short form", () => {
    expect([0, 12, 65, 180, 24 * 60, 3 * 24 * 60].map((m) => formatRelative(ago(m)))).toEqual(["just now", "12 min ago", "1 hour ago", "3 hours ago", "yesterday", "3 days ago"]);
    expect(formatRelative(ago(40 * 24 * 60))).toBe("Nov 12");
    expect(formatRelative(null)).toBe("never");
    expect(formatRelative("not a date")).toBe("—");
  });

  it("writes the year only when it is another one", () => {
    expect(formatDate("2026-12-21")).toBe("Dec 21");
    expect(formatDate("2025-12-21")).toBe("Dec 21, 2025");
    expect(formatDay("2026-12-21")).toBe("Mon, Dec 21");
    expect(formatDay("unknown")).toBe("Undated");
    expect(formatDateTime("2026-12-21T14:30:00")).toBe("Dec 21, 2:30 PM");
    expect(formatDateTime("2025-12-21T09:05:00")).toBe("Dec 21, 2025, 9:05 AM");
  });
});

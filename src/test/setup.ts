import { beforeEach, vi } from "vitest";
// Pure-browser tests have no local server; individual API tests override this.
vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
// The samples carry dates, and some pages change with the hour or the year, so it is always this evening. Modules read the clock while they load, before any beforeEach.
const now = new Date(2026, 11, 22, 21);
vi.setSystemTime(now);
beforeEach(() => { vi.setSystemTime(now); });

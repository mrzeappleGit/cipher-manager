import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Automation } from "../lib/automations";
import type { AuditEntry } from "../types";
import AutomationsPage from "./Automations";

const io = vi.hoisted(() => ({ snapshot: false, automations: [] as Automation[], history: [] as AuditEntry[], openJobs: vi.fn() }));
vi.mock("../api", () => ({
  isSnapshot: () => io.snapshot,
  isTauri: () => true,
  api: { getAudit: vi.fn(async () => []), getSkills: vi.fn(async () => []), loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}) },
}));
vi.mock("../components/Layout", () => ({ Page: ({ actions, children }: { actions: React.ReactNode; children: React.ReactNode }) => <div>{actions}{children}</div> }));
vi.mock("../lib/automations", async (original) => ({ ...(await original<typeof import("../lib/automations")>()), useAutomations: () => io.automations }));
vi.mock("../lib/jobs", () => ({ useJobs: () => ({ jobs: [], history: io.history, error: null }), loadHistory: vi.fn(), recoverJobs: vi.fn(), openJobs: io.openJobs }));
vi.mock("../lib/settings", () => ({ useSettings: () => ({ actingMode: true }), getSettings: () => ({ actingMode: true }) }));

const NOW = new Date(2026, 11, 22, 10, 40); // a Tuesday
const automation = (name: string, time: string, more: Partial<Automation> = {}): Automation => ({ id: name, name, time, prompt: "Do it.", enabled: true, lastRun: null, ...more });
const run = (label: string, status: AuditEntry["status"], outputExcerpt = ""): AuditEntry => {
  const at = new Date(2026, 11, 22, 7, 32).toISOString();
  return { id: `run of ${label}`, skill: "automation", label, status, outputExcerpt, startedAt: at, finishedAt: at, exitCode: null, cwd: null, prompt: "", bin: "", args: "" };
};

beforeEach(() => {
  vi.setSystemTime(NOW);
  Object.assign(io, { snapshot: false, automations: [], history: [] });
  io.openJobs.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const open = () => {
  render(<MemoryRouter><AutomationsPage /></MemoryRouter>);
  return screen.getAllByRole("row").slice(1);
};

it("puts the next run first and what is switched off last, with days and time in words", () => {
  io.automations = [
    automation("Duplicates", "22:00", { days: [1, 3], enabled: false }),
    automation("Old import", "25:00"),
    automation("Review", "17:30", { days: [5], system: true }),
    automation("Brief", "08:00", { lastRun: NOW.toDateString() }),
    automation("Stand-up", "12:00", { days: [1, 2, 3, 4, 5] }),
  ];
  const text = open().map((row) => row.textContent!.replace(/\u00a0/g, " "));
  ["Stand-up", "Brief", "Review", "Old import", "Duplicates"].forEach((name, i) => expect(text[i]).toMatch(new RegExp(`^${name}`)));
  ["Weekdays 12:00 PM", "Every day 8:00 AM", "Fridays 5:30 PM", "Every day 25:00", "Mon, Wed 10:00 PM"].forEach((when, i) => expect(text[i]).toContain(when));
  expect(text[3]).toContain("no valid day or time");
  expect(text[4]).toContain("paused");
});

it("shows how a Windows task went when it was started by hand", () => {
  io.automations = [automation("Weekly review", "17:30", { days: [5], system: true })];
  io.history = [run("Weekly review", "failed", "Folder missing.")];
  const [row] = open();
  expect(row.textContent).toContain("failed 7:32 AM: Folder missing.");
  fireEvent.click(within(row).getAllByRole("button", { name: /^View output/ })[0]);
  expect(io.openJobs).toHaveBeenCalledWith("run of Weekly review");
});

it("only lets a snapshot be read", () => {
  io.snapshot = true;
  io.automations = [automation("Brief", "08:00")];
  io.history = [run("Brief", "done")];
  const [row] = open();
  const off = (el: HTMLElement) => (el as HTMLButtonElement | HTMLInputElement).disabled;
  expect(off(within(row).getByRole("switch", { name: "Brief" }))).toBe(true);
  expect(within(row).getAllByRole("button", { name: /Run now|Delete/, hidden: true }).every(off)).toBe(true);
  expect(off(screen.getByRole("button", { name: "Add automation" }))).toBe(true);
  expect(within(row).getAllByRole("button", { name: /^View output/ }).some(off)).toBe(false);
});

it("cuts a long error to two lines and shows the rest on request", () => {
  const tall = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(90);
  io.automations = [automation("Brief", "08:00")];
  io.history = [run("Brief", "failed", "Folder missing. ".repeat(20))];
  const [row] = open();
  const more = within(row).getAllByRole("button", { name: "Show all" })[0];
  const words = row.querySelector(".line-clamp-2:not(p)")!;
  fireEvent.click(more);
  expect(more.textContent).toBe("Show less");
  expect(words.className).not.toContain("line-clamp");
  fireEvent.click(more);
  expect(words.className).toContain("line-clamp-2");
  tall.mockRestore();
});

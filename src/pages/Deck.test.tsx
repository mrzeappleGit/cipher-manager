import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { addTodo, todosReady, useTodoStatus } from "../lib/deckStore";
import { aiSummarize } from "../lib/meetingRec";
import { setModel, setSettings, settingsReady } from "../lib/settings";
import { notify } from "../lib/toast";
import DeckPage from "./Deck";

vi.mock("../components/Layout", () => ({ Page: ({ children }: any) => <main>{children}</main> }));
vi.mock("../lib/meetingRec", async (real) => ({ ...(await real<typeof import("../lib/meetingRec")>()), aiSummarize: vi.fn() }));
vi.mock("../lib/deckStore", async (real) => ({ ...(await real<typeof import("../lib/deckStore")>()), useTodoStatus: vi.fn(() => "ready") }));
vi.mock("../api", () => ({
  isTauri: () => true, isSnapshot: () => false, isWebServer: () => false, dataMode: vi.fn(async () => "tauri"),
  api: {
    loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}),
    getDeck: vi.fn(), getUsageStats: vi.fn(async () => null), listProjects: vi.fn(async () => []), getTaskDetail: vi.fn(async () => ({ notes: "", subtasks: [], comments: [], attachments: [] })),
    listVault: vi.fn(async () => []), listRecordings: vi.fn(async () => []), listUserScripts: vi.fn(async () => []),
    readVaultFile: vi.fn(async () => "---\ntitle: Sponsor call\n---\n"), writeVaultFile: vi.fn(async () => {}), syncVaultGit: vi.fn(async () => ""), openUrl: vi.fn(async () => {}),
  },
}));

const at = (hour: number, minute = 0) => {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
};
const meeting = (title: string, from: number, to: number) => ({ title, start: at(from), end: at(to), location: "Zoom", url: null, kind: "Video", who: null, description: null });
const task = (name: string, due: string) => ({ id: name, name, due, proj: "Events", assignee: "Sam", section: "Blocked", tags: ["external"], url: null, numSubtasks: 0, fields: [{ name: "Priority", value: "High" }] });

beforeEach(async () => {
  await settingsReady;
  setSettings({ vaultDir: "D:\\Vault\\", hiddenTags: [], hiddenFields: [], deckMineOnly: false });
  vi.mocked(api.getDeck).mockResolvedValue({
    events: [meeting("Standup", 9, 10), meeting("Same hour", 9, 10)], tasks: [task("Late one", new Date(Date.now() - 3 * 864e5).toISOString())],
    live: true, eventsLive: true, tasksLive: true, source: "Calendar live · live tasks", generatedAt: at(8), notes: ["Asana: 1 project could not be read"],
  } as any);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
/** The page keeps what it read, so a day of its own needs a key of its own. */
const day = (name: string, events: object[], tasks: object[] = []) => {
  setSettings({ asanaProject: name });
  vi.mocked(api.getDeck).mockResolvedValue({ events, tasks, live: true, eventsLive: true, tasksLive: true, source: "Calendar live · live tasks", generatedAt: at(8), notes: [] } as any);
};
const note = (name: string) => [{ name: `output/meetings/${name}.md`, path: `D:\\Vault\\output\\meetings\\${name}.md`, sizeBytes: 1, modified: "2026-12-18T10:00:00Z", kind: "vault" }] as any;
const show = () => render(<MemoryRouter><DeckPage /></MemoryRouter>);

it("counts two meetings in one hour as one booked hour and says what is late", async () => {
  show();
  expect(await screen.findByText("2 meetings, 1h booked")).toBeTruthy();
  expect(screen.getByText("Asana: 1 project could not be read")).toBeTruthy();
  const row = screen.getByText("Late one").closest("button")!;
  expect(row.textContent).toMatch(/^Late oneEvents, since .+, high, blocked, Sam, #external$/);
  fireEvent.click(row);
  expect(await screen.findByRole("dialog", { name: "Late one" })).toBeTruthy();
});

it("shows simultaneous events on separate lines and keeps all-day events available", async () => {
  day("diary", [meeting("Planning day", 0, 24), meeting("Standup", 9, 10), meeting("Review", 9, 10)]);
  const { container } = show();
  const allDay = within(await screen.findByRole("list", { name: "All day" }));
  const bars = [...container.querySelectorAll<HTMLElement>(".diary-bars i")];
  expect(bars).toHaveLength(2);
  expect(bars[0].style.left).toEqual(bars[1].style.left);
  expect(bars[0].style.top).not.toEqual(bars[1].style.top);
  fireEvent.click(allDay.getByRole("button", { name: /Planning day/ }));
  expect(await screen.findByRole("dialog", { name: "Planning day" })).toBeTruthy();
});

it("names the next meeting once today's are over", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date().setHours(19, 30, 0, 0) });
  const later = (iso: string) => new Date(new Date(iso).getTime() + 864e5).toISOString();
  day("evening", [meeting("Standup", 9, 10), { ...meeting("Roadmap workshop", 9, 10), start: later(at(9)), end: later(at(10)) }]);
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Roadmap workshop" }));
  expect(await screen.findByRole("dialog", { name: "Roadmap workshop" })).toBeTruthy();
});

it("has the day's meetings in order of time, with the call to join on the next one", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date().setHours(10, 40, 0, 0) });
  day("plates", [{ ...meeting("Sponsor call", 13, 14), url: "https://zoom.us/j/1" }, meeting("Lunch", 12, 13), meeting("Review", 10, 11)].map((e) => (e.title === "Lunch" ? { ...e, kind: "Block", location: "—" } : e)));
  show();
  const plates = within(await screen.findByRole("list", { name: "Meetings today" })).getAllByRole("listitem");
  expect(plates.map((p) => within(p).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent))).toEqual([
    ["Review, now, 10:00 to 11:00 AM, Zoom", "Record"],
    ["Lunch, 12:00 to 1:00 PM"],
    ["Sponsor call, 1:00 to 2:00 PM, Zoom", "Join Sponsor call", "Prepare for Sponsor call"],
  ]);
  expect(screen.getByText("20 min left")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Week" }));
  expect(within(screen.getByRole("list", { name: "Next 7 days" })).getAllByRole("button")).toHaveLength(3);
});

it("keeps the focus on a meeting whose button goes away when it starts", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: new Date().setHours(9, 59, 30, 0) });
  day("starting", [meeting("Review", 10, 11), meeting("Planning", 14, 15)]);
  show();
  await act(() => vi.advanceTimersByTimeAsync(10));
  screen.getByRole("button", { name: "Prepare for Review" }).focus();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(screen.queryByRole("button", { name: "Prepare for Review" })).toBeNull();
  expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Review, now/);
});

it("doesn't draw sample meetings as your day", async () => {
  day("demo", [meeting("Made up", 9, 10)]);
  vi.mocked(api.getDeck).mockResolvedValue({ events: [meeting("Made up", 9, 10)], tasks: [], live: false, eventsLive: false, tasksLive: false, source: "Sample data", generatedAt: at(8), notes: [] } as any);
  show();
  expect(await screen.findByText("Connect your calendar to see your day here.")).toBeTruthy();
  expect(screen.queryByText("Made up")).toBeNull();
});

it("asks for no details of a sample task", async () => {
  vi.mocked(api.getTaskDetail).mockClear();
  day("samples", [], [{ ...task("Sample", at(23)), id: "" }]);
  show();
  fireEvent.click((await screen.findByText("Sample")).closest("button")!);
  expect(await screen.findByRole("dialog", { name: "Sample" })).toBeTruthy();
  expect(api.getTaskDetail).not.toHaveBeenCalled();
});

it("keeps a note locked while the AI writes, and shows what it wrote after a second look", async () => {
  let file = "---\ntitle: Sponsor call\n---\n\n## Transcript\n\nHello\n";
  let answer!: (summary: string) => void;
  vi.mocked(aiSummarize).mockReturnValue(new Promise((ok) => (answer = ok)));
  vi.mocked(api.readVaultFile).mockImplementation(async () => file);
  vi.mocked(api.writeVaultFile).mockImplementation(async (_dir, _name, next) => void (file = next));
  vi.mocked(api.listVault).mockResolvedValue(note("2026-12-18 sponsor-call"));
  setSettings({ provider: "openai-compatible" });
  setModel("openai-compatible", "llama3");
  show();
  fireEvent.click(await screen.findByText("sponsor-call"));
  fireEvent.click(await screen.findByRole("button", { name: "Summarize" }));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByText("sponsor-call"));
  expect((await screen.findByRole("button", { name: "Find tasks" })).hasAttribute("disabled")).toBe(true);
  answer("Price agreed");
  expect(await screen.findByText("Price agreed")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Find tasks" }).hasAttribute("disabled")).toBe(false);
});

it("adds the AI's answer to the note as it is by then", async () => {
  let file = "---\ntitle: Sponsor call\n---\n\n## Transcript\n\n**Speaker 1:** Hello\n";
  let answer!: (summary: string) => void;
  vi.mocked(aiSummarize).mockReturnValue(new Promise((ok) => (answer = ok)));
  vi.mocked(api.readVaultFile).mockImplementation(async () => file);
  vi.mocked(api.writeVaultFile).mockImplementation(async (_dir, name, next) => void (name.includes("sponsor-call") && (file = next))); // people get pages too
  vi.mocked(api.listVault).mockResolvedValue(note("2026-12-18 sponsor-call"));
  setSettings({ provider: "openai-compatible" });
  setModel("openai-compatible", "llama3");
  const page = show();
  fireEvent.click(await screen.findByText("sponsor-call"));
  fireEvent.click(await screen.findByRole("button", { name: "Summarize" }));
  page.unmount();
  file = file.replace("Speaker 1", "Robin"); // renamed on a second visit to the page
  answer("Price agreed");
  await vi.waitFor(() => expect(file).toContain("Price agreed"));
  expect(file).toContain("**Robin:** Hello");
});

it("writes nothing once another vault is chosen", async () => {
  let answer!: (summary: string) => void;
  vi.mocked(aiSummarize).mockReturnValue(new Promise((ok) => (answer = ok)));
  vi.mocked(api.readVaultFile).mockResolvedValue("---\ntitle: Sponsor call\n---\n\n## Transcript\n\nHello\n");
  vi.mocked(api.writeVaultFile).mockClear();
  vi.mocked(api.listVault).mockResolvedValue(note("2026-12-18 sponsor-call"));
  setSettings({ provider: "openai-compatible" });
  setModel("openai-compatible", "llama3");
  const failed = vi.spyOn(notify, "error");
  show();
  fireEvent.click(await screen.findByText("sponsor-call"));
  fireEvent.click(await screen.findByRole("button", { name: "Summarize" }));
  act(() => setSettings({ vaultDir: "D:\\Other" }));
  answer("Price agreed");
  await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(expect.stringContaining("The vault changed")));
  expect(api.writeVaultFile).not.toHaveBeenCalled();
});

it("changes nothing on My list while the saved one can't be read", async () => {
  await todosReady;
  addTodo("Send the invoice");
  vi.mocked(useTodoStatus).mockReturnValue("error");
  show();
  expect((await screen.findByRole("alert")).textContent).toContain("Your saved list couldn't load");
  for (const name of ["Send the invoice", "Remove Send the invoice", "Add a to-do", "Add"]) expect(screen.getByLabelText<HTMLInputElement>(name).disabled).toBe(true);
  vi.mocked(useTodoStatus).mockReturnValue("ready");
});

it("opens a meeting note in Obsidian by its path inside the vault", async () => {
  vi.mocked(api.listVault).mockResolvedValue(note("2026-12-18 sponsor-call"));
  show();
  fireEvent.click(await screen.findByText("sponsor-call"));
  fireEvent.click(await screen.findByText("Open in Obsidian"));
  expect(api.openUrl).toHaveBeenCalledWith(`obsidian://open?path=${encodeURIComponent("D:\\Vault/output/meetings/2026-12-18 sponsor-call.md")}`);
});

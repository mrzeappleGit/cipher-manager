import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listProjects: vi.fn(), listApps: vi.fn(), searchFiles: vi.fn(), openPath: vi.fn(), openSearchWindow: vi.fn(), refresh: vi.fn() }));
const mocks = vi.hoisted(() => ({ openJobs: vi.fn(), tell: vi.fn(), askWork: vi.fn(), createMission: vi.fn(() => ({ id: "m1" })), desktop: true, paused: false, collecting: false, dispatch: vi.fn(async () => {}) }));
const patchrook = vi.hoisted(() => ({ url: "", openUrl: vi.fn(async () => {}) }));
vi.mock("../api", () => ({ api: { ...api, openUrl: patchrook.openUrl }, isTauri: () => mocks.desktop, isSnapshot: () => false }));
vi.mock("../lib/jobs", () => ({ openJobs: mocks.openJobs }));
vi.mock("../lib/toast", () => ({ notify: { error: vi.fn(), success: vi.fn() }, withToast: (p: Promise<void>) => p }));
vi.mock("../lib/settings", () => ({ getSettings: () => ({ workDir: "" }), usePatchrookUrl: () => patchrook.url }));
vi.mock("../lib/missions", () => ({ createMission: mocks.createMission, useMissionConnection: () => null }));
vi.mock("../lib/shell", () => ({ useShell: () => ({ messages: [], busy: false }), newChat: vi.fn() }));
vi.mock("../lib/continuity/client", () => ({ isContinuityDesktop: () => mocks.desktop, useContinuity: () => ({ paused: mocks.paused }), collecting: () => mocks.collecting, dispatch: mocks.dispatch }));
vi.mock("./continuity/Work", () => ({
  canAnswer: () => true, WorkHistory: ({ children }: { children: (s: unknown) => unknown }) => children({}),
  useWork: () => ({ projects: [], project: "", question: "", error: "", answer: null, pending: false, onAsk: mocks.askWork, onProject: vi.fn() }),
}));
vi.mock("./continuity/WorkQuestions", () => ({ MAX: 500, QUICK: ["What am I working on?"], WorkAnswerView: () => null }));
vi.mock("./ShellThread", () => ({ ShellThread: () => <p>the conversation</p>, tell: mocks.tell }));
vi.mock("./ResultTrail", () => ({ ResultTrail: () => null }));
vi.mock("./MicButton", () => ({ MicButton: ({ onText }: { onText: (t: string) => void }) => <button onClick={() => onText("spoken words")}>Microphone</button> }));

function Route() { return <output>{useLocation().pathname}</output>; }
const input = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Ask Cipher or jump to anything" });
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const key = (key: string, more = {}) => fireEvent.keyDown(input(), { key, ...more });
const chosen = () => document.querySelector(".results [aria-selected=true]");
const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(185); }); };

async function mount(at = "/") {
  const { FieldDialog } = await import("./FieldDialog");
  const { openField } = await import("../lib/field");
  const { ConversationReady } = await import("../lib/conversationStatus");
  render(<StrictMode><MemoryRouter initialEntries={[at]}><ConversationReady.Provider value><button onClick={openField}>Ask</button><FieldDialog /><Route /></ConversationReady.Provider></MemoryRouter></StrictMode>);
  const button = screen.getByRole("button", { name: "Ask" });
  button.focus();
  fireEvent.keyDown(button, { key: "k", ctrlKey: true });
  return button;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.desktop = true;
  patchrook.url = "";
  mocks.paused = mocks.collecting = false;
  api.listProjects.mockResolvedValue([]);
  api.listApps.mockResolvedValue([]);
  api.searchFiles.mockResolvedValue([]);
  api.openPath.mockResolvedValue(undefined);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("opens the configured Patchrook dashboard from Ctrl+K without asking Cipher", async () => {
  patchrook.url = "https://review.example.ts.net:8443/";
  await mount();
  type("Open Patchrook dashboard");
  await settle();
  expect(chosen()).toHaveTextContent("Open Patchrook dashboard");
  key("Enter");
  expect(patchrook.openUrl).toHaveBeenCalledWith(patchrook.url);
  expect(mocks.tell).not.toHaveBeenCalled();
});

it("does not offer the dashboard until configured", async () => {
  await mount();
  type("Patchrook");
  await settle();
  expect(screen.queryByText("Open Patchrook dashboard")).toBeNull();
});

it("keeps the choice and the text as project and program results arrive", async () => {
  let projects!: (v: unknown[]) => void;
  let apps!: (v: unknown[]) => void;
  api.listProjects.mockImplementation(() => new Promise((r) => (projects = r)));
  api.listApps.mockImplementation(() => new Promise((r) => (apps = r)));
  await mount();
  type("show");
  expect(chosen()).toHaveTextContent("Show jobs");
  await act(async () => apps([{ name: "Showcase", path: "app" }]));
  key("ArrowDown");
  expect(chosen()).toHaveTextContent("Showcase");
  await act(async () => projects([{ id: "1", name: "Showroom", path: "room" }]));
  expect(input()).toHaveValue("show");
  expect(chosen()).toHaveTextContent("Showcase");
  expect(input()).toHaveAttribute("aria-activedescendant", chosen()!.id);
  expect(api.listProjects).toHaveBeenCalledTimes(1);
  key("Enter");
  expect(api.openPath).toHaveBeenCalledWith("app");
  expect(mocks.openJobs).not.toHaveBeenCalled();
});

it("keeps the first match chosen when a project lands above it", async () => {
  let projects!: (v: unknown[]) => void;
  api.listProjects.mockImplementation(() => new Promise((r) => (projects = r)));
  await mount();
  type("show jobs");
  await act(async () => projects([{ id: "p", name: "Show jobs report", path: "report" }]));
  expect(chosen()).toHaveTextContent(/^Show jobs$/);
  key("Enter");
  expect(mocks.openJobs).toHaveBeenCalledOnce();
});

it("never opens an older query's files", async () => {
  let late!: (v: unknown[]) => void;
  api.searchFiles.mockResolvedValueOnce([{ name: "Atlas", path: "old" }])
    .mockImplementationOnce(() => new Promise((r) => (late = r)))
    .mockResolvedValueOnce([{ name: "Quartz", path: "new" }]);
  await mount();
  type("atlas");
  await settle();
  expect(chosen()).toHaveTextContent("Atlas");
  type("zephyr");
  key("ArrowDown");
  key("Enter"); // still searching: neither the old file nor a question to Cipher
  expect(api.openPath).not.toHaveBeenCalled();
  expect(mocks.tell).not.toHaveBeenCalled();
  expect(input()).not.toHaveAttribute("aria-activedescendant");
  await settle();
  type("quartz");
  await settle();
  await act(async () => late([{ name: "Zephyr", path: "late" }]));
  expect(chosen()).toHaveTextContent("Quartz");
  key("Enter");
  expect(api.openPath).toHaveBeenCalledWith("new");
});

it("gives the focus back, keeps the text, and ignores held keys and composition", async () => {
  const button = await mount();
  await settle();
  expect(chosen()).toBeNull(); // an empty field chooses nothing
  type("terminal");
  expect(chosen()).toHaveTextContent("Agents");
  key("k", { ctrlKey: true, repeat: true });
  key("Enter", { isComposing: true });
  key("Enter", { repeat: true });
  expect(input()).toHaveFocus();
  key("Escape");
  expect(button).toHaveFocus();
  fireEvent.keyDown(button, { key: "K", metaKey: true });
  expect(input()).toHaveValue("terminal");
  type("notes");
  key("Enter");
  expect(screen.getByText("/documents")).toBeInTheDocument();
  fireEvent.click(button);
  expect(input()).toHaveValue("");
});

it("asks Cipher with a question, and only makes a mission when that is chosen", async () => {
  await mount();
  await settle();
  type("send the sponsor invoice");
  await settle();
  expect(chosen()).toBeNull();
  key("Enter");
  expect(mocks.tell).toHaveBeenCalledExactlyOnceWith("send the sponsor invoice", false);
  expect(mocks.createMission).not.toHaveBeenCalled();
  type("send the sponsor invoice");
  await settle();
  key("End");
  expect(chosen()).toHaveTextContent("Create a mission: send the sponsor invoice");
  key("Enter");
  expect(mocks.createMission).toHaveBeenCalledExactlyOnceWith("send the sponsor invoice", { cwd: "" });
  expect(screen.getByText("/missions/m1")).toBeInTheDocument();
  expect(mocks.tell).toHaveBeenCalledOnce();
});

it("asks with Ctrl+Enter also when something is chosen, and with Enter when nothing matches", async () => {
  await mount();
  await settle();
  type("usage");
  expect(chosen()).not.toBeNull();
  key("Enter", { ctrlKey: true });
  expect(mocks.tell).toHaveBeenLastCalledWith("usage", false);
  type("zzzz");
  await settle();
  key("Enter");
  expect(mocks.tell).toHaveBeenLastCalledWith("zzzz", false);
});

it("keeps a question on this PC while the switch is on", async () => {
  await mount();
  await settle();
  fireEvent.click(screen.getByRole("switch", { name: "Only on this PC" }));
  expect(screen.queryByText("Microphone")).toBeNull(); // speech would leave the PC
  type("what did I promise the sponsor");
  key("Enter");
  expect(mocks.askWork).toHaveBeenCalledExactlyOnceWith("what did I promise the sponsor");
  expect(mocks.tell).not.toHaveBeenCalled();
});

it("has nothing private where the private history doesn't exist", async () => {
  mocks.desktop = false;
  await mount();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByText("Ask about my work")).toBeNull();
});

it("pauses and resumes the private history from every page, and offers neither while it is off", async () => {
  mocks.collecting = true;
  await mount();
  type("private history");
  fireEvent.click(screen.getByText("Pause private history"));
  expect(mocks.dispatch).toHaveBeenLastCalledWith({ type: "pause", paused: true });
  cleanup();
  mocks.collecting = false; mocks.paused = true;
  await mount();
  type("private history");
  fireEvent.click(screen.getByText("Resume private history"));
  expect(mocks.dispatch).toHaveBeenLastCalledWith({ type: "pause", paused: false });
  cleanup();
  mocks.paused = false;
  await mount();
  type("private history");
  expect(screen.queryByText(/(Pause|Resume) private history/)).toBeNull();
});

it("lists pages after a failed load and tries again next time", async () => {
  api.listApps.mockRejectedValueOnce(new Error("secret server details"));
  const button = await mount();
  await settle();
  expect(screen.queryByText(/secret server details/)).toBeNull();
  key("Escape");
  fireEvent.click(button);
  await settle();
  expect(api.listApps).toHaveBeenCalledTimes(2);
  expect(api.listProjects).toHaveBeenCalledTimes(1);
  type("preferences");
  key("Enter");
  expect(screen.getByText("/settings")).toBeInTheDocument();
});

it("chooses by pointer only when it really moved, and closes on a click beside it", async () => {
  await mount();
  await settle();
  const row = screen.getByRole("option", { name: /Skills/ });
  fireEvent.pointerMove(row, { clientX: 5, clientY: 5 });
  expect(row).toHaveAttribute("aria-selected", "true");
  key("ArrowDown");
  const next = chosen();
  fireEvent.pointerMove(row, { clientX: 5, clientY: 5 });
  expect(chosen()).toBe(next);
  expect(fireEvent.mouseDown(row)).toBe(false); // the focus stays in the field
  fireEvent.mouseDown(screen.getByRole("dialog"));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  fireEvent.mouseDown(document.querySelector(".overlay")!);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("opens what is written out in full, however many words it has", async () => {
  await mount("/usage");
  type("calendar & tasks");
  await settle();
  key("Enter");
  expect(mocks.tell).not.toHaveBeenCalled();
  expect(document.querySelector("output")).toHaveTextContent("/deck");
});

it("asks with spoken words at once, and puts them behind what is already typed", async () => {
  await mount();
  fireEvent.click(screen.getByRole("button", { name: "Microphone" }));
  expect(mocks.tell).toHaveBeenCalledWith("spoken words", true);
  type("add this:");
  fireEvent.click(screen.getByRole("button", { name: "Microphone" }));
  expect(mocks.tell).toHaveBeenCalledTimes(1);
  expect(input()).toHaveValue("add this: spoken words");
});

it("keeps what follows a private answer on this PC until the way back is taken", async () => {
  await mount();
  fireEvent.click(screen.getByRole("button", { name: "What am I working on?" }));
  type("and what is left to do there?");
  await settle();
  expect(screen.queryByRole("option", { name: /Create a mission/ })).toBeNull();
  key("Enter");
  expect(mocks.askWork).toHaveBeenLastCalledWith("and what is left to do there?");
  expect(mocks.tell).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Back to the conversation" }));
  type("and what is left to do there?");
  key("Enter");
  expect(mocks.tell).toHaveBeenCalledTimes(1);
});

it("says that a question is too long for this PC instead of cutting it", async () => {
  await mount();
  type(`${"word ".repeat(120)}?`);
  fireEvent.click(screen.getByRole("switch", { name: "Only on this PC" }));
  key("Enter");
  expect(mocks.askWork).not.toHaveBeenCalled();
  expect(screen.getByTitle(/Too long to ask on this PC/)).toBeInTheDocument();
});

it("keeps the text when no mission came of it", async () => {
  await mount();
  mocks.createMission.mockImplementationOnce(() => { throw new Error("no room"); });
  type("tidy the overlays");
  await settle();
  fireEvent.click(screen.getByRole("option", { name: /Create a mission/ }));
  const { openField } = await import("../lib/field");
  act(openField);
  expect(input()).toHaveValue("tidy the overlays");
});

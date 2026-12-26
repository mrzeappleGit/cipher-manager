import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { setSettings, settingsReady } from "../lib/settings";
import AgentsPage from "./Agents";

const xterm = vi.hoisted(() => ({ data: (_data: string) => {}, options: {} as { disableStdin?: boolean } }));
vi.mock("../components/Layout", () => ({ Page: ({ title, subtitle, actions, children }: any) => <main><h1>{title}</h1><div>{subtitle}</div>{actions}{children}</main> }));
vi.mock("../api", () => ({
  isTauri: () => true, isSnapshot: () => false, isWebServer: () => false,
  api: {
    loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}),
    agentList: vi.fn(async () => [{ id: "a1", title: "Overlays", cwd: "D:\\dev\\overlays", startedMs: 0, status: "running" }]),
    agentSpawn: vi.fn(async () => null), agentKill: vi.fn(async () => ({})), agentRemove: vi.fn(async () => ({})), agentRead: vi.fn(), agentWrite: vi.fn(), agentResize: vi.fn(),
    listProjects: vi.fn(async () => ["App", "Gone"].map((name) => ({ id: name, name, path: `D:\\dev\\${name}`, pathExists: name !== "Gone" }))),
  },
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    constructor(public options: object) { xterm.options = options; }
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler() {}
    onData(fn: (data: string) => void) { xterm.data = fn; return { dispose() {} }; }
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

beforeEach(() => settingsReady);
afterEach(cleanup);
const show = () => render(<MemoryRouter><AgentsPage /></MemoryRouter>);

it("starts the chosen engine in the chosen project, which stays shown until another folder is typed", async () => {
  setSettings({ actingMode: true, codexBin: "" });
  show();
  fireEvent.click(await screen.findByText("New session"));
  await screen.findByText("App");
  expect(screen.queryByText("Gone")).toBeNull();
  const project = screen.getByLabelText("Project") as HTMLSelectElement;
  fireEvent.change(project, { target: { value: "App" } });
  expect(project.value).toBe("App");
  fireEvent.click(screen.getByText("Codex"));
  await act(async () => fireEvent.click(screen.getByText("Start Codex here")));
  expect(api.agentSpawn).toHaveBeenCalledExactlyOnceWith({ bin: "codex", cwd: "D:\\dev\\App" });
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "D:\\elsewhere" } });
  expect(project.value).toBe("");
});

it("takes the focus along to the open session and back to its row", async () => {
  Object.assign(document, { fonts: { load: () => new Promise(() => {}) } }); // so no terminal opens here
  setSettings({ actingMode: true });
  show();
  const row = (await screen.findByText("Overlays")).closest("button")!;
  fireEvent.click(row);
  expect(document.activeElement).toBe(screen.getByLabelText("All sessions"));
  fireEvent.click(screen.getByLabelText("All sessions"));
  expect(document.activeElement).toBe(row);
});

it("opens a session it has just started", async () => {
  Object.assign(document, { fonts: { load: () => new Promise(() => {}) } }); // so no terminal opens here
  setSettings({ actingMode: true });
  show();
  await screen.findByText("Overlays");
  const fresh = { id: "b2", title: "Fresh", cwd: "D:\\dev\\App", startedMs: 0, status: "running" } as const;
  vi.mocked(api.agentSpawn).mockResolvedValueOnce(fresh);
  vi.mocked(api.agentList).mockResolvedValueOnce([fresh]);
  fireEvent.click(screen.getByText("New session"));
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: fresh.cwd } });
  fireEvent.click(screen.getByText("Start Claude here"));
  const back = await screen.findByLabelText("All sessions");
  expect(document.activeElement).toBe(back);
});

it("asks before it kills a session, and says which one", async () => {
  show();
  fireEvent.click(await screen.findByLabelText("Kill Overlays"));
  expect(screen.getByRole("dialog")).toHaveTextContent("Kill “Overlays”?");
  fireEvent.click(screen.getByText("Cancel"));
  expect(api.agentKill).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Kill Overlays"));
  await act(async () => fireEvent.click(screen.getByText("Kill session")));
  expect(api.agentKill).toHaveBeenCalledExactlyOnceWith("a1");
});

it("removes an exited session without asking", async () => {
  vi.mocked(api.agentList).mockResolvedValueOnce([{ id: "a2", title: "Old one", cwd: "D:\\dev", startedMs: 0, status: "exited", exitCode: 1 }]);
  show();
  await act(async () => fireEvent.click(await screen.findByLabelText("Remove Old one")));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.agentRemove).toHaveBeenCalledExactlyOnceWith("a2");
});

it("offers no new session while acting mode is off", async () => {
  setSettings({ actingMode: false });
  show();
  await screen.findByText("Overlays");
  expect(screen.queryByText("New session")).toBeNull();
});

describe("typing into a session", () => {
  const list = vi.mocked(api.agentList), read = vi.mocked(api.agentRead), write = vi.mocked(api.agentWrite), resize = vi.mocked(api.agentResize);
  const sessions = [
    { id: "a", startedMs: 100, title: "Alpha", cwd: "A", status: "running" },
    { id: "b", startedMs: 110, title: "Beta", cwd: "B", status: "running" },
  ] as Awaited<ReturnType<typeof api.agentList>>;
  const line = () => screen.getByRole("textbox", { name: "Terminal line draft" }) as HTMLInputElement;
  const edit = (value: string) => fireEvent.change(line(), { target: { value } });
  const button = (name: string) => screen.getByRole("button", { name });
  const advance = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  async function select(title: string) {
    fireEvent.click(screen.getByText(title));
    await advance();
  }
  async function mount() {
    render(<StrictMode><MemoryRouter><AgentsPage /></MemoryRouter></StrictMode>);
    await advance();
    await select("Alpha");
  }
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    Object.assign(document, { fonts: { load: async () => [] } });
    setSettings({ actingMode: true });
    list.mockResolvedValue(sessions);
    read.mockResolvedValue({ dataB64: "", status: "running", offset: 0 });
    resize.mockResolvedValue({});
    write.mockResolvedValue({});
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

  it("keeps an exact UTF-8 line through read recovery and only retries the edited draft on request", async () => {
    await mount();
    write.mockRejectedValueOnce(new Error("private failure"));
    edit("  café 🌿");
    fireEvent.click(button("Send"));
    await advance();
    expect(write.mock.calls[0][1]).toBe(Buffer.from("  café 🌿\r").toString("base64"));
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't confirm that your last line arrived.");
    expect(screen.queryByText(/private failure/)).toBeNull();
    read.mockRejectedValueOnce(new Error("offline"));
    await advance(2200);
    expect(button("Send the line again")).toBeDisabled();
    await advance(2400);
    expect(line()).toHaveValue("  café 🌿");
    expect(button("Send the line again")).toBeEnabled();
    expect(write).toHaveBeenCalledTimes(1);
    edit("updated");
    fireEvent.click(button("Send the line again"));
    await advance();
    expect(write).toHaveBeenCalledTimes(2);
    expect(atob(write.mock.calls[1][1])).toBe("updated\r");
    expect(line()).toHaveValue("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("pauses raw xterm data and quick keys together until explicit resume", async () => {
    await mount();
    write.mockRejectedValueOnce(new Error("failure"));
    act(() => { xterm.data("a"); xterm.data("\r"); });
    await advance();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't confirm that your last keys arrived.");
    expect(button("Enter")).toBeDisabled();
    act(() => xterm.data("\r"));
    fireEvent.click(button("Resume typing"));
    expect(write).toHaveBeenCalledTimes(1);
    fireEvent.click(button("Escape"));
    await advance();
    expect(atob(write.mock.calls[1][1])).toBe("\x1b");
  });

  it("keeps drafts separate across switches and aborts outstanding sends without replay", async () => {
    await mount();
    let finish!: (answer: Record<string, never>) => void;
    write.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    edit("draft A");
    fireEvent.click(button("Send"));
    expect(line().readOnly).toBe(true);
    await select("Beta");
    expect(write.mock.calls[0][2]!.aborted).toBe(true);
    expect(line()).toHaveValue("");
    edit("draft B");
    finish({});
    await advance(3200);
    await select("Alpha");
    expect(line()).toHaveValue("draft A");
    expect(button("Send the line again")).toBeEnabled();
    await select("Beta");
    expect(line()).toHaveValue("draft B");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
    list.mockResolvedValue([{ ...sessions[1], startedMs: 200 }]);
    await advance(3200);
    expect(line()).toHaveValue("");
  });

  it("blocks all interactive input when Acting mode is off", async () => {
    setSettings({ actingMode: false });
    await mount();
    expect(line().readOnly).toBe(true);
    expect(button("Send")).toBeDisabled();
    act(() => xterm.data("x"));
    await advance();
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps an exited session read-only with its draft available to copy", async () => {
    await mount();
    edit("copy me");
    read.mockResolvedValue({ dataB64: "", status: "exited", offset: 5, exitCode: 0 });
    await advance(2100);
    expect(line().readOnly).toBe(true);
    expect(line()).toHaveValue("copy me");
    expect(button("Enter")).toBeDisabled();
    act(() => xterm.data("x"));
    expect(write).not.toHaveBeenCalled();
  });

  it("opens read-only when typing was switched off before the font was there", async () => {
    let ready!: () => void;
    Object.assign(document, { fonts: { load: () => new Promise<void>((resolve) => (ready = resolve)) } });
    await mount();
    act(() => setSettings({ actingMode: false }));
    ready();
    await advance();
    expect(xterm.options.disableStdin).toBe(true);
    act(() => setSettings({ actingMode: true }));
    expect(xterm.options.disableStdin).toBe(false);
  });

  it("takes an empty field away when the session ends, and the focus stays in its place", async () => {
    await mount();
    line().focus();
    read.mockResolvedValue({ dataB64: "", status: "exited", offset: 5, exitCode: 0 });
    await advance(2100);
    expect(screen.queryByRole("textbox", { name: "Terminal line draft" })).toBeNull();
    expect(document.activeElement).toHaveTextContent("This session exited with code 0.");
  });
});

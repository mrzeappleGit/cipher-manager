import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../api";
import { Handoff } from "./Handoff";
import { createMission, flushMissions, getMission, getProjectBrief, saveProjectBrief } from "../../lib/missions";
import { ConversationReady } from "../../lib/conversationStatus";
import { send } from "../../lib/shell";
import Chat from "../../pages/Chat";
import { PrivateAsk } from "./PrivateAsk";
import type { Snapshot } from "../../lib/continuity/client";

const settings = vi.hoisted(() => ({ actingMode: true, vaultDir: "fixture" }));
const disk = vi.hoisted(() => ({ missions: null as string | null }));
vi.mock("../../api", () => ({
  isTauri: () => true, isSnapshot: () => false,
  api: { previewExport: vi.fn(), confirmExport: vi.fn(), cancelExport: vi.fn(async () => {}),
    askLocal: vi.fn(), loadAppState: vi.fn(async () => disk.missions),
    saveAppState: vi.fn(async (_key: string, raw: string) => { disk.missions = raw; }) },
}));
vi.mock("../../lib/settings", () => ({ getSettings: () => settings, useSettings: () => settings }));
vi.mock("../../lib/ai", () => ({ runPrompt: vi.fn() }));
vi.mock("../../lib/shell", () => ({ send: vi.fn(), useShell: () => ({ messages: [], busy: false }) }));
vi.mock("../../lib/jobs", () => ({}));
vi.mock("../../lib/speech", () => ({}));
vi.mock("../MicButton", () => ({ MicButton: () => null }));
vi.mock("../Layout", () => ({ Page: ({ children }: { children: React.ReactNode }) => children }));
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });
const T = 1_800_000_000_000;
const payload = { kind: "inbox" as const, proposal: { title: "Reviewed handoff", noteType: "lesson",
  targetRel: "output/memory/test.md", reason: "Explicit export", project: "", body: "Check playback",
  sources: [{ kind: "other", label: "Synthetic checkpoint v3" }] } };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T);
  settings.actingMode = true;
  vi.mocked(api.previewExport).mockResolvedValue({ token: "once", expiresAt: T + 300000, payload });
  vi.mocked(api.confirmExport).mockResolvedValue(payload);
});
const selection = { kind: "checkpoint" as const, id: "fixture", revision: 3, policyRevision: 1 };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const choose = (value: string) => fireEvent.change(screen.getByLabelText("Destination"), { target: { value } });
/** The main button names what it does. */
const CONFIRM: Record<string, string> = { inbox: "Send to the memory inbox", chat: "Open as chat draft", mission: "Add to the draft", brief: "Add to the brief" };
async function preview(kind = "inbox") {
  render(<MemoryRouter><Handoff selection={selection} projectId="studio" /></MemoryRouter>);
  click("Review handoff");
  choose(kind);
  await act(async () => click("Preview"));
  return screen.getByRole("button", { name: CONFIRM[kind] });
}

it("shows every proposal field and requires approval before inbox submission", async () => {
  const inbox = api.confirmExport;
  const confirm = await preview();
  expect(inbox).not.toHaveBeenCalled();
  expect(screen.getByText(/auto-approved/i)).toHaveTextContent(/sync/i);
  for (const value of ["lesson", "Explicit export", "Synthetic checkpoint v3", "output/memory/test.md", "Check playback"]) {
    expect(document.body.textContent).toContain(value);
  }
  await act(async () => { fireEvent.click(confirm); });
  expect(inbox).toHaveBeenCalledExactlyOnceWith("once", { kind: "inbox", dir: "fixture" });
  expect(confirm).toBeDisabled();
});

it("selects a native brief for a hashed private checkpoint", async () => {
  const privateProjectId = "a".repeat(64);
  createMission("Native project", { projectId: "native" });
  saveProjectBrief("native", "Manual note");
  const copy = { kind: "brief" as const, text: "Manual note\n\nReviewed" };
  vi.mocked(api.previewExport).mockResolvedValueOnce({token:"ok", expiresAt:T+300000, payload:copy});
  vi.mocked(api.confirmExport).mockResolvedValueOnce(copy);
  render(<MemoryRouter><Handoff selection={selection} projectId={privateProjectId} /></MemoryRouter>);
  click("Review handoff");
  choose("brief");
  fireEvent.change(screen.getByLabelText("Shared project"), {target:{value:"native"}});
  await act(async () => click("Preview"));
  expect(api.previewExport).toHaveBeenCalledWith(selection, {kind:"brief",projectId:"native",privateProjectId,version:1,before:"Manual note"});
  await act(async () => click(CONFIRM.brief));
  expect(getProjectBrief("native")?.text).toBe(copy.text);
  expect(getProjectBrief(privateProjectId)).toBeUndefined();
});

it("reports an accepted inbox receipt even when it arrives after the review deadline", async () => {
  const confirm = await preview();
  vi.mocked(api.confirmExport).mockImplementationOnce(async () => {
    vi.setSystemTime(T+300001);
    return payload;
  });
  await act(async () => { fireEvent.click(confirm); });
  expect(screen.getByRole("status")).toHaveTextContent("Submitted to the memory inbox");
});

it("invalidates the preview on any destination change", async () => {
  const confirm = await preview();
  choose("chat");
  expect(confirm).toBeDisabled();
  choose("inbox");
  expect(confirm).toBeDisabled();
  expect(api.cancelExport).toHaveBeenCalledWith("once");
});

it("checks Acting mode again at confirmation", async () => {
  const confirm = await preview();
  settings.actingMode = false;
  await act(async () => { fireEvent.click(confirm); });
  expect(api.confirmExport).not.toHaveBeenCalled();
});

it("allows a private draft with Acting off and clears it when the checkpoint changes", async () => {
  settings.actingMode = false;
  const copy = { kind: "private" as const, text: "Private handoff canary" };
  vi.mocked(api.previewExport).mockResolvedValueOnce({ token: "local", expiresAt: T + 300000, payload: copy });
  vi.mocked(api.confirmExport).mockResolvedValueOnce(copy);
  const view = (revision: number) => <MemoryRouter><Handoff selection={{ ...selection, revision }} /></MemoryRouter>;
  const { rerender } = render(view(3));
  click("Review handoff");
  await act(async () => click("Preview"));
  await act(async () => click("Prepare privately"));
  expect(screen.getByText(copy.text)).toBeVisible();
  rerender(view(4));
  expect(screen.queryByText(copy.text)).toBeNull();
  expect(api.saveAppState).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("keeps an answer out of history and the provider, pre-filling only the chat composer", async () => {
  const snapshot = { policyRevision: 1, generation: 2, checkpoints: [], sources: {}, recommendation: {} } as unknown as Snapshot;
  const chat = { kind: "chat" as const, text: "Reviewed evidence\nSecond line" };
  vi.mocked(api.askLocal).mockResolvedValueOnce({ generation: 2, exportKey: "evidence", sourceIds: ["E1"],
    allowed: [], evidence: [{ sourceId: "E1", projectId: "studio", at: T, text: "Reviewed evidence",
      evidence: "Second line", kind: "Decision", lastKnown: false, sources: [] }] });
  vi.mocked(api.previewExport).mockResolvedValueOnce({ token: "answer", expiresAt: T + 300000, payload: chat });
  vi.mocked(api.confirmExport).mockResolvedValueOnce(chat);
  function Composer() {
    const location = useLocation();
    expect(location.search).toBe("");
    expect(location.state).toBeNull();
    return <Chat />;
  }
  render(<MemoryRouter><ConversationReady.Provider value><Routes>
    <Route path="/" element={<PrivateAsk snapshot={snapshot} projectId="studio" />} />
    <Route path="/chat" element={<Composer />} />
  </Routes></ConversationReady.Provider></MemoryRouter>);
  fireEvent.focus(screen.getByLabelText("Private question"));
  fireEvent.change(screen.getByLabelText("Private question"), { target: { value: "Private question canary" } });
  await act(async () => click("Ask"));
  click("Review handoff");
  choose("chat");
  await act(async () => click("Preview"));
  expect(screen.queryByLabelText("Message Cipher")).toBeNull();
  await act(async () => click(CONFIRM.chat));
  expect(screen.getByLabelText("Message Cipher")).toHaveValue(chat.text);
  expect(document.body.textContent).not.toContain("canary");
  expect(send).not.toHaveBeenCalled();
  expect(api.saveAppState).not.toHaveBeenCalled();
});

it("attaches the exact source only to the selected draft and blocks oversized sources", async () => {
  const first = createMission("First");
  const second = createMission("Second");
  const source = { id: "source-1", kind: "project" as const, href: "/", title: "Review", text: "Checked" };
  const copy = { kind: "mission" as const, source };
  vi.mocked(api.previewExport).mockResolvedValueOnce({ token: "long", expiresAt: T + 300000,
    payload: { ...copy, source: { ...source, text: "x".repeat(4001) } } })
    .mockResolvedValueOnce({ token: "ok", expiresAt: T + 300000, payload: copy });
  vi.mocked(api.confirmExport).mockResolvedValueOnce(copy);
  render(<MemoryRouter><Handoff selection={selection} /></MemoryRouter>);
  click("Review handoff");
  choose("mission");
  fireEvent.change(screen.getByLabelText("Mission draft"), { target: { value: second.id } });
  await act(async () => click("Preview"));
  expect(screen.getByText(CONFIRM.mission)).toBeDisabled();
  await act(async () => click("Preview"));
  expect(document.body.textContent).toContain("source-1");
  await act(async () => click(CONFIRM.mission));
  expect(getMission(first.id)!.sources).toEqual([]);
  expect(getMission(second.id)).toMatchObject({ sources: [source], status: "draft", runs: [] });
});

it("preserves a manual edit during brief review, then appends only after a fresh preview", async () => {
  saveProjectBrief("studio", "Authoritative");
  const copy = { kind: "brief" as const, text: "Authoritative\n\nAppend" };
  const fresh = { ...copy, text: "Manual edit\n\nAppend" };
  vi.mocked(api.previewExport).mockResolvedValueOnce({ token: "one", expiresAt: T + 300000, payload: copy })
    .mockResolvedValueOnce({ token: "two", expiresAt: T + 300000, payload: fresh });
  vi.mocked(api.confirmExport).mockResolvedValueOnce(fresh);
  const button = await preview("brief");
  expect(screen.getByText("Authoritative")).toBeVisible();
  expect(screen.getByText("Append")).toBeVisible();
  act(() => { saveProjectBrief("studio", "Manual edit"); });
  expect(button).toBeDisabled();
  expect(getProjectBrief("studio")!.text).toBe("Manual edit");
  await act(async () => click("Preview"));
  await act(async () => click(CONFIRM.brief));
  expect(getProjectBrief("studio")).toMatchObject({ text: fresh.text, version: 3 });
});

for (const kind of ["mission", "brief"] as const) {
  it.each(["before", "after"])("protects an unrelated phone edit made %s previewing a " + kind, async when => {
    const m = createMission("Target draft");
    const original = saveProjectBrief("target", "Authoritative");
    saveProjectBrief("other", "Desktop version");
    await flushMissions();
    const phone = JSON.parse(disk.missions!);
    const other = phone.briefs.find((b: { projectId: string }) => b.projectId === "other");
    other.text = "Newer phone version";
    other.version++;
    const newer = JSON.stringify(phone);
    const copy = kind === "mission"
      ? { kind, source: { id: "s", kind: "project" as const, title: "Checked", text: "Reviewed", href: "/" } }
      : { kind, text: "Authoritative\n\nReviewed" };
    vi.mocked(api.previewExport).mockResolvedValue({ token: "guard", expiresAt: T + 300000, payload: copy });
    vi.mocked(api.confirmExport).mockResolvedValue(copy);
    vi.mocked(api.saveAppState).mockClear();
    if (when === "before") disk.missions = newer;
    render(<MemoryRouter><Handoff selection={selection} projectId="target" /></MemoryRouter>);
    click("Review handoff");
    choose(kind);
    if (kind === "mission") fireEvent.change(screen.getByLabelText("Mission draft"), { target: { value: m.id } });
    await act(async () => click("Preview"));
    if (when === "after") {
      expect(screen.getByText(CONFIRM[kind])).toBeEnabled();
      disk.missions = newer;
    }
    await act(async () => click(CONFIRM[kind]));
    expect(disk.missions).toBe(newer);
    expect(api.saveAppState).not.toHaveBeenCalled();
    expect(getMission(m.id)).toBe(m);
    expect(getProjectBrief("target")).toBe(original);
    expect(screen.getByRole("status")).toHaveTextContent(/shared mission data changed/i);
  });
}

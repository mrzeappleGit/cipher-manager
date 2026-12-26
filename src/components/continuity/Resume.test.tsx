import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { aiRequest as provider, api } from "../../api";
import { continuity, type Checkpoint, type Control, type Fact, type Snapshot } from "../../lib/continuity/client";
import { Resume } from "./Resume";
import { ContinuityControls, ContinuityRunner } from "./Controls";
import SessionView from "../../pages/SessionView";
import Overview from "../../pages/Overview";
import type { SessionSummary } from "../../types";

vi.mock("../../api", () => ({
  isTauri: () => true, isSnapshot: () => false, aiRequest: vi.fn(), dataMode: vi.fn(async () => "desktop"),
  api: { continuityRead: vi.fn(), continuityControl: vi.fn(), continuityRefresh: vi.fn(), saveAppState: vi.fn(),
    getSession: vi.fn(), agentSpawn: vi.fn(), openTerminal: vi.fn(), getUsageStats: vi.fn(async () => null), listProjects: vi.fn(async () => []) },
}));
const missions = vi.hoisted(() => vi.fn((): object[] => []));
vi.mock("../../lib/missions", () => ({ useMissions: missions, useMissionConnection: () => null, MISSION_STATE: { active: { text: "in progress" } } }));
vi.mock("../../lib/settings", () => ({ useSettings: () => ({ actingMode: true }) }));
vi.mock("../Layout", () => ({ Page: ({ actions, children }: { actions?: React.ReactNode; children: React.ReactNode }) => <>{actions}{children}</>, Hero: ({ children }: { children: React.ReactNode }) => <>{children}</>, AskField: () => null }));
vi.mock("../DeckReminders", () => ({ useDeckData: () => ({}) }));
vi.mock("../../lib/automations", () => ({ useAutomations: () => [] }));
vi.mock("../../lib/jobs", () => ({ useJobs: () => ({ jobs: [], history: [] }) }));
vi.mock("../../lib/attention", () => ({ deriveAttention: () => [], useAttentionDismissals: () => [], visibleAttention: () => [] }));
const now = 1_800_000_000_000;
const mirrored = api.saveAppState;
const hash = "a".repeat(64);
function fixture(next = "verify playback"): Snapshot {
  const fact: Fact = { source: "claude", at: now - 100, kind: "answer", localRef: "/projects/p/sessions/s",
    text: "Fixed the failed export.\nNext: verify playback", provenance: "observed", confidence: "high" };
  const action: Fact = next === "verify playback" ? { ...fact, text: next } :
    { ...fact, source: "user", kind: "correction", localRef: "", text: next, provenance: "userConfirmed" };
  const c: Checkpoint = { id: "edit", projectId: hash, projectLabel: "Right / Highlights", relinked: false,
    goal: { ...fact, kind: "user", text: "Finish reel", at: now - 200 }, outcome: fact,
    latest: fact, action, unfinished: action, blocker: null, pinned: false, dismissed: false,
    done: false, waiting: false, conflict: false, laterUntil: null, revision: 1, lastUserAt: now - 200 };
  const other = { ...c, id: "old", projectId: "b".repeat(64), projectLabel: "Left / Highlights",
    latest: { ...fact, localRef: "/projects/old/sessions/x", text: "Old reel" } };
  const choice = { id: c.id, label: next, source: "claude", localRef: fact.localRef,
    sourceAgeMs: 100, lastKnown: false, blocker: null };
  return { generation: 1, policyRevision: 1, paused: false, retentionDays: 7, exclusions: [], roots: [],
    sources: { claude: { enabled: true, canImport: false, needsReview: false, status: "fresh", lastAt: now } },
    checkpoints: [other, c], unassigned: [], refreshedFor: "change",
    recommendation: { current: choice, suggested: choice, alternatives: [], reason: "Open step in your current project.",
      deadlineWarning: false, warnings: [] } };
}
async function publish(snapshot: Snapshot) {
  vi.mocked(api.continuityRead).mockResolvedValue(snapshot);
  await act(() => continuity.read());
}
const view = (id?: string) => render(<MemoryRouter><Resume projectId={id} otherwise={id ? undefined : "nothing leads"} /></MemoryRouter>);
/** The work that leads: its next step stands there in big letters. */
const lead = () => within(document.querySelector<HTMLElement>(".lead")!);
const button = (name: string) => screen.getByRole("button", { name });
beforeEach(async () => {
  missions.mockReturnValue([]);
  vi.spyOn(Date, "now").mockReturnValue(now);
  await publish(fixture());
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("keeps per-user Chrome setup and domain links separate from collection and sync", async () => {
  const s = fixture();
  s.roots = [{ id: hash, path: "C:/fixtures/Highlights" }];
  s.sources = { browser: { enabled: false, canImport: false, needsReview: false, status: "off", lastAt: null } };
  const linked = { ...s, domains: { "edit.example": hash } };
  vi.mocked(api.continuityControl).mockResolvedValueOnce(s).mockResolvedValueOnce(linked).mockResolvedValueOnce(s);
  await publish(s);
  render(<ContinuityControls />);
  const toggle = screen.getByRole("switch", { name: "Chrome" }) as HTMLInputElement;
  expect(toggle.disabled).toBe(true);
  expect(api.continuityControl).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Set up Chrome domains"));
  await act(async () => { fireEvent.click(button("Install Chrome host")); });
  expect(api.continuityControl).toHaveBeenLastCalledWith({ type: "browserHost", install: true, actingMode: true, generation: 1 });
  fireEvent.change(screen.getByLabelText("Exact HTTPS domain"), { target: { value: "Edit.Example" } });
  await act(async () => { fireEvent.click(button("Link domain")); });
  expect(api.continuityControl).toHaveBeenLastCalledWith({ type: "domain", domain: "edit.example", project: hash, generation: 1 });
  expect(toggle.disabled || toggle.checked).toBe(false);
  await act(async () => { fireEvent.click(button("Unlink domain")); });
  expect(api.continuityControl).toHaveBeenLastCalledWith({ type: "domain", domain: "edit.example", project: null, generation: 1 });
  expect(toggle.disabled).toBe(true);
  expect(mirrored).not.toHaveBeenCalled();
});

it("requires separate local screenshot consent for each linked creative app", async () => {
  const s = fixture();
  const off = { enabled: false, canImport: false, needsReview: false, lastAt: null, status: "off" as const };
  s.sources = {
    foreground: { ...off, enabled: true, status: "fresh" },
    "vision-blender": { ...off, canInspect: true },
    "vision-premiere": { ...off, canInspect: false },
  };
  const source = "vision-blender";
  vi.mocked(api.continuityControl).mockResolvedValueOnce({
    ...s, sources: { ...s.sources, [source]: { ...s.sources[source], enabled: true, status: "waiting" } },
  });
  await publish(s);
  render(<ContinuityControls />);
  const toggle = screen.getByLabelText("Blender screenshots") as HTMLInputElement;
  expect(toggle.checked || toggle.disabled).toBe(false);
  expect((screen.getByLabelText("Premiere Pro screenshots") as HTMLInputElement).disabled).toBe(true);
  expect(api.continuityControl).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(toggle); });
  expect(api.continuityControl).toHaveBeenCalledWith({ type: "source", source, enabled: true, generation: 1 });
  expect(toggle.checked).toBe(true);
  expect(screen.getByText("Waiting for a linked window or next interval")).toBeTruthy();
  expect(mirrored).not.toHaveBeenCalled();
});

it("links documents locally and polls only an enabled foreground source every five seconds", async () => {
  const s = fixture();
  s.roots = [{ id: hash, path: "C:/fixtures/Highlights" }];
  s.sources = { foreground: { enabled: false, canImport: false, needsReview: false, status: "off", lastAt: null } };
  const linked: Snapshot = { ...s, links: [{ project: hash, id: "link", path: "C:/fixtures/Reel.blend", source: "foreground" }] };
  const active: Snapshot = { ...linked, sources: { foreground: { ...s.sources.foreground, enabled: true } } };
  vi.mocked(api.continuityControl).mockResolvedValueOnce(linked).mockResolvedValueOnce(active);
  vi.mocked(api.continuityRefresh).mockResolvedValue(active);
  await publish(s);
  vi.useFakeTimers();
  try {
    render(<><ContinuityControls /><ContinuityRunner /></>);
    const toggle = screen.getByRole("switch", { name: "Creative apps" }) as HTMLInputElement;
    expect(toggle.disabled).toBe(true);
    await act(async () => { fireEvent.click(button("Link creative file")); });
    expect(api.continuityControl).toHaveBeenCalledWith({ type: "chooseLink", generation: 1, project: hash, source: "foreground" });
    expect(api.continuityRefresh).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(toggle); });
    expect(api.continuityControl).toHaveBeenLastCalledWith({ type: "source", generation: 1, source: "foreground", enabled: true });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(api.continuityRefresh).toHaveBeenLastCalledWith({ generation: 1, input: { foregroundOnly: true }, remember: false });
    await publish({ ...active, paused: true });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(api.continuityRefresh).toHaveBeenCalledTimes(2);
    expect(mirrored).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it("explains the scope of review for ambiguous moves before reconnecting", async () => {
  const state = fixture();
  state.links = [{ id: "folder", path: "C:/fixtures/Meetings", source: "meetings", project: hash }];
  state.sources = { meetings: { enabled: true, canImport: false, needsReview: false, status: "gap", lastAt: null, reviewLinkedFiles: true } };
  await publish(state);
  const noteReview = { source: "meetings", token: "review-id", files: ["C:/fixtures/Meetings/one.md"] };
  vi.mocked(api.continuityControl).mockResolvedValueOnce({ ...state, noteReview }).mockResolvedValueOnce(state);
  render(<ContinuityControls />);
  expect(screen.getByText(/Files may have moved from an excluded path/)).toBeTruthy();
  expect(api.continuityControl).not.toHaveBeenCalled();
  expect(screen.queryByText("Confirm listed files and reconnect")).toBeNull();
  await act(async () => { fireEvent.click(button("Review files")); });
  expect(api.continuityControl).toHaveBeenCalledWith({ type: "previewNotes", source: "meetings", generation: 1 });
  expect(screen.getByText(noteReview.files[0])).toBeTruthy();
  await act(async () => { fireEvent.click(button("Confirm listed files and reconnect")); });
  expect(api.continuityControl).toHaveBeenLastCalledWith({ type: "confirmNotes", source: "meetings", token: "review-id", generation: 1 });
});

it("resume_without_mission", async () => {
  const start = performance.now();
  render(<MemoryRouter><Routes>
    <Route path="/" element={<Overview />} />
    <Route path="/projects/:projectId/sessions/:sessionId" element={<SessionView />} />
  </Routes></MemoryRouter>);
  expect(screen.getByRole("region", { name: "Resume work" })).toBeTruthy();
  const today = within(screen.getByRole("region", { name: "Today's priorities" }));
  const link = lead().getByRole("link", { name: "Open session" });
  expect(today.getAllByRole("link", { name: "Open session" })[0].getAttribute("href")).toBe("/projects/p/sessions/s");
  expect(link.getAttribute("href")).toBe("/projects/p/sessions/s");
  expect(lead().getByText(/^Right \/ Highlights, /)).toBeTruthy();
  expect(screen.getByText("No open missions.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Create a mission" }).getAttribute("href")).toBe("/missions");
  expect(screen.getByText("Connect your calendar to see your day here.")).toBeTruthy();
  expect(screen.getByText("Recent results")).toBeTruthy();
  expect(lead().getByText("verify playback")).toBeTruthy();
  expect(screen.getByText(/Fixed the failed export/)).toBeTruthy();
  expect(document.body.textContent).not.toContain(hash);
  expect(performance.now() - start).toBeLessThan(30_000);
  expect(api.getSession).not.toHaveBeenCalled();
  vi.mocked(api.getSession).mockRejectedValueOnce(new Error("private path"));
  fireEvent.click(link);
  const missing = await screen.findByText(/session unavailable/i);
  expect(missing.textContent).toContain("Last known");
  expect(api.getSession).toHaveBeenCalledWith("p", "s");
  expect(api.getSession).toHaveBeenCalledTimes(1);
  expect(api.agentSpawn).not.toHaveBeenCalled();
  expect(api.openTerminal).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("private path");
});

it("ask_offline_and_correct", async () => {
  const mounted = view("p");
  fireEvent.focus(screen.getByLabelText("Private question"));
  for (const [question, answer] of [
    ["What am I working on?", "Finish reel"], ["Where did I leave off?", "Fixed the failed export"],
    ["What should I do next?", "verify playback"],
  ]) {
    fireEvent.click(button(question));
    expect(screen.getByRole("log").textContent).toContain(answer);
  }
  fireEvent.change(screen.getByLabelText("Private question"), { target: { value: "private unknown" } });
  fireEvent.click(button("Ask"));
  expect(screen.getByRole("log").textContent).toContain("stays on this PC");
  fireEvent.click(button("Close private questions"));
  fireEvent.focus(screen.getByLabelText("Private question"));
  expect(screen.getByRole("log").textContent).toBe("");
  fireEvent.click(button("Close private questions"));
  let saved = fixture();
  vi.mocked(api.continuityControl).mockImplementationOnce(async (change: Control & { generation: number }) => {
    if (change.type === "correct" && change.id === "edit" && change.edit.type === "replace")
      saved = fixture(change.edit.text);
    return saved;
  });
  fireEvent.click(button("Change next step"));
  fireEvent.change(screen.getByLabelText("Next step"), { target: { value: "Verify export" } });
  await act(async () => { fireEvent.click(button("Save step")); });
  expect(api.continuityControl).toHaveBeenCalledWith({ type: "correct", id: "edit", generation: 1,
    edit: { type: "replace", text: "Verify export" } });
  mounted.unmount();
  await publish(saved);
  view();
  expect(lead().getByText("Verify export")).toBeTruthy();
  expect(document.body.textContent).not.toContain("Next: verify playback");
  fireEvent.click(screen.getByRole("button", { name: /^Evidence/ }));
  expect(document.body.textContent).toContain("Next: verify playback");
  expect(provider).not.toHaveBeenCalled();
  expect(mirrored).not.toHaveBeenCalled();
});

it("dismisses and defers live Deck prompts on this PC only", async () => {
  const s = fixture();
  s.checkpoints = [];
  s.sources.tasks = { ...s.sources.claude };
  s.recommendation.current = null;
  s.recommendation.suggested = { ...s.recommendation.suggested!, id:hash, label:"Review", source:"tasks", localRef:"/deck" };
  vi.mocked(api.continuityControl).mockResolvedValue(s);
  await publish(s);
  view();
  for (const [name,until] of [["Later, 1 hour", now+3600000],["Dismiss",null]] as const) {
    await act(async () => { fireEvent.click(button(name)); });
    expect(api.continuityControl).toHaveBeenLastCalledWith({ type:"deferDeck", id:hash, until, generation:1 });
  }
  expect(mirrored).not.toHaveBeenCalled();
  await publish({ ...s, sources:{tasks:{...s.sources.tasks,status:"stale"}} });
  expect(screen.queryByText("Review")).toBeNull();
});

it("keeps the connected session link when the saved step is old", async () => {
  const s = fixture();
  s.checkpoints[1].latest.at -= 2 * 86_400_000;
  await publish(s);
  view();
  expect(screen.getByRole("link", { name:"Open session" }).getAttribute("href")).toBe("/projects/p/sessions/s");
  expect(screen.getAllByText(/Last known/).length).toBeGreaterThan(0);
});

it("clears private drafts on pause and forget, marks stale and disconnected handoffs", async () => {
  view();
  for (const [status, words] of [["stale", "its source hasn't been checked lately"], ["disconnected", "its source is unavailable"]] as const) {
    fireEvent.click(button("Ask privately"));
    fireEvent.change(screen.getByLabelText("Private question"), { target: { value: "private draft" } });
    const s = fixture();
    s.sources.claude.status = status;
    if (status === "stale") await publish({ ...s, paused: true, policyRevision: 2 });
    await publish({ ...s, policyRevision: status === "stale" ? 3 : 4 });
    expect(screen.queryByDisplayValue("private draft")).toBeNull();
    expect(screen.queryByRole("link", { name: "Open session" })).toBeNull();
    expect(screen.getAllByText(/Last known/).length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain(words);
  }
});

it("keeps Deck separate from current work and reports pin warnings and alternatives", async () => {
  const s = fixture();
  s.sources.calendar = { ...s.sources.claude };
  const r = s.recommendation;
  r.suggested = { ...r.current!, id: "meeting", label: "Prepare for budget", source: "calendar", localRef: "/deck" };
  r.reason = "Meeting starts in 5 min.";
  r.alternatives = [{ ...r.current!, id: "old", label: "Trim the cut" }];
  await publish(s);
  view();
  expect(screen.getByText("Working on")).toBeTruthy();
  expect(screen.getByText("Recommended next")).toBeTruthy();
  expect(screen.getByText(/Meeting starts in 5 min\./)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open Calendar & tasks" }).getAttribute("href")).toBe("/deck");
  expect(screen.getAllByText("Trim the cut").length).toBeGreaterThan(0);
  r.suggested = r.current;
  r.warnings = ["Prepare for budget · Meeting starts in 5 min."];
  r.deadlineWarning = true;
  await publish({ ...s });
  expect(screen.getByText("Prepare for budget: Meeting starts in 5 min.")).toBeTruthy();
});

it("leads with what is recommended, with the current work when that can't be shown, and with something else when nothing is open", async () => {
  const s = fixture();
  s.sources.tasks = { ...s.sources.claude };
  s.recommendation.suggested = { ...s.recommendation.current!, id: hash, label: "Review", source: "tasks", localRef: "/deck" };
  await publish(s);
  view();
  expect(lead().getByText("Review")).toBeTruthy();
  const stale = { ...s, sources: { ...s.sources, tasks: { ...s.sources.tasks, status: "stale" as const } } };
  await publish(stale);
  expect(screen.queryByText("Review")).toBeNull();
  expect(lead().getByText("Fixed the failed export.")).toBeTruthy();
  expect(lead().getByText("verify playback")).toBeTruthy();
  const none = { ...s.recommendation, current: null, suggested: null };
  await publish({ ...stale, recommendation: none });
  expect(lead().getByText(/^Left \/ Highlights, /)).toBeTruthy();
  expect(screen.queryByText("nothing leads")).toBeNull();
  await publish({ ...stale, recommendation: none, checkpoints: s.checkpoints.map((c) => ({ ...c, done: true })) });
  expect(document.querySelector(".lead")).toBeNull();
  expect(screen.getByText("nothing leads")).toBeTruthy();
});

it("keeps a half typed correction when a recommendation comes, and an open row when newer work comes", async () => {
  const s = fixture();
  s.sources.tasks = { ...s.sources.claude };
  s.recommendation.suggested = null;
  const more = (from: number) => Array.from({ length: 5 }, (_, i) => ({ ...s.checkpoints[0], id: "more" + (from + i) }));
  await publish({ ...s, checkpoints: [...more(0), ...s.checkpoints] });
  view();
  fireEvent.click(button("Change next step"));
  fireEvent.change(screen.getByLabelText("Next step"), { target: { value: "Ask Sam again" } });
  const open = () => [...document.querySelectorAll("details")].filter(d => d.open).length;
  const fifth = document.querySelectorAll("details")[4];
  fifth.open = true;
  fireEvent(fifth, new Event("toggle"));
  const suggested = { ...s.recommendation.current!, id: hash, label: "Review", source: "tasks", localRef: "/deck" };
  await publish({ ...s, checkpoints: [...more(5), ...more(0), ...s.checkpoints], recommendation: { ...s.recommendation, suggested } });
  expect(screen.getByText("Recommended next")).toBeTruthy();
  expect(screen.getByDisplayValue("Ask Sam again")).toBeTruthy();
  expect([open(), document.querySelectorAll("details").length]).toEqual([1, 6]);
  expect(button("Show 5 more")).toBeTruthy();
});

it("keeps a half typed correction when one check fails, and in a row that is closed for a moment", async () => {
  const s = fixture();
  s.recommendation.suggested = null;
  const checkpoints = [...s.checkpoints].reverse();
  await publish({ ...s, checkpoints });
  view();
  fireEvent.click(button("Change next step"));
  fireEvent.change(screen.getByLabelText("Next step"), { target: { value: "Ask Sam again" } });
  await publish({ ...s, checkpoints, recommendation: { ...s.recommendation, current: null, reason: "Waiting for a fresh check" } });
  expect(screen.getByDisplayValue("Ask Sam again")).toBeTruthy();
  const row = document.querySelector("details")!;
  const toggle = (open: boolean) => { row.open = open; fireEvent(row, new Event("toggle")); };
  toggle(true);
  fireEvent.click(within(row).getByRole("button", { name: "Change next step" }));
  fireEvent.change(within(row).getByLabelText("Next step"), { target: { value: "Ask Rob" } });
  toggle(false);
  toggle(true);
  expect(within(row).getByDisplayValue("Ask Rob")).toBeTruthy();
});

it("keeps a half typed correction on the page of a project when a recommendation comes and goes", async () => {
  const s = fixture();
  const checkpoints = [{ ...s.checkpoints[0], id: "other", projectId: hash }, ...s.checkpoints];
  const show = (suggested: Snapshot["recommendation"]["suggested"]) =>
    publish({ ...s, checkpoints, recommendation: { ...s.recommendation, suggested } });
  await show(null);
  view(hash);
  fireEvent.click(button("Change next step"));
  fireEvent.change(screen.getByLabelText("Next step"), { target: { value: "Ask Sam again" } });
  await show({ ...s.recommendation.current!, id: "other", label: "Old reel" });
  expect(screen.getByText(/Recommended next/)).toBeTruthy();
  expect(screen.getByDisplayValue("Ask Sam again")).toBeTruthy();
  await show(null);
  expect(screen.queryByText(/Recommended next/)).toBeNull();
  expect(screen.getByDisplayValue("Ask Sam again")).toBeTruthy();
});

it("scopes encoded native links and linked missions, excluding moved objectives", async () => {
  const s = fixture();
  const [, c] = s.checkpoints;
  c.latest.localRef = "/projects/p%20one/sessions/s%23one";
  await publish(s);
  const first = view("p one");
  expect(screen.getByRole("link", { name: "Open session" }).getAttribute("href")).toBe(c.latest.localRef);
  await publish({ ...s, checkpoints: [{ ...c, projectId: "new", relinked: true }] });
  expect(screen.queryByText("verify playback")).toBeNull();
  first.unmount();
  s.sources.missions = { ...s.sources.claude };
  missions.mockReturnValue([{ id: "m", projectId: "native", title: "Tour" }]);
  c.latest = { ...c.latest, source: "missions", localRef: "/missions/m" };
  await publish({ ...s });
  const project = view("native");
  expect(within(project.container).getByRole("link", { name: "Open mission" }).getAttribute("href")).toBe("/missions/m");
});

it("preserves mission focus and hides private controls with no saved work", async () => {
  missions.mockReturnValue([{ id: "m", title: "Mission title", status: "active", plan: [] }]);
  const s = fixture();
  await publish({ ...s, checkpoints: [], recommendation: { ...s.recommendation, current: null, suggested: null } });
  await act(async () => { render(<MemoryRouter><Overview /></MemoryRouter>); });
  expect(lead().getByRole("link", { name: "Open mission" })).toBeTruthy();
  expect(lead().getByText("Mission title")).toBeTruthy();
  expect(screen.queryByText("Ask privately")).toBeNull();
});

it("matches a merged Codex session without using the folder name", async () => {
  const s = fixture();
  s.sources.codex = { ...s.sources.claude };
  s.checkpoints[1].latest = { ...s.checkpoints[1].latest, source: "codex", localRef: "/projects/codex--p/sessions/codex-s" };
  await publish(s);
  const sessions = [{ id: "codex-s", tool: "codex" }] as SessionSummary[];
  render(<MemoryRouter><Resume projectId="claude-p" sessions={sessions} /></MemoryRouter>);
  expect(screen.getByRole("link", { name: "Open session" }).getAttribute("href")).toBe("/projects/codex--p/sessions/codex-s");
  expect(screen.getByText("verify playback")).toBeTruthy();
  expect(screen.queryByText("Left / Highlights")).toBeNull();
});

it.each(["alternative", "saved"])("answers about the displayed %s when another project leads", async kind => {
  const s = fixture();
  const [c] = s.checkpoints;
  c.goal = { ...c.latest, kind: "user", text: "Cut the trailer" };
  c.outcome = { ...c.latest, text: "Audio balanced" };
  c.action = { ...c.latest, text: "Trim the cut" };
  if (kind === "alternative") s.recommendation.alternatives = [
    { ...s.recommendation.current!, id: c.id, localRef: c.latest.localRef, label: c.action.text },
  ];
  await publish(s);
  view("old");
  expect(screen.getByText("Audio balanced")).toBeTruthy();
  fireEvent.focus(screen.getByLabelText("Private question"));
  for (const [question, answer] of [
    ["What am I working on?", "Cut the trailer"], ["Where did I leave off?", "Audio balanced"],
    ["What should I do next?", "Trim the cut"],
  ]) {
    fireEvent.click(button(question));
    const reply = screen.getByRole("log").firstElementChild!.textContent;
    expect(reply).toContain(answer);
    expect(reply).toContain("Left / Highlights");
    expect(reply).not.toContain("Right / Highlights");
  }
});

it("honors a waiting correction on a saved handoff and unavailable session until a newer user step", async () => {
  const s = fixture();
  const [, c] = s.checkpoints;
  c.waiting = true;
  c.blocker = { ...c.latest, at: now - 20, text: "Approval", provenance: "userConfirmed" };
  s.recommendation.current = s.recommendation.suggested = null;
  await publish(s);
  render(<MemoryRouter><Routes>
    <Route path="/" element={<Resume projectId="p" />} />
    <Route path="/projects/:projectId/sessions/:sessionId" element={<SessionView />} />
  </Routes></MemoryRouter>);
  expect(document.body.textContent).not.toContain("verify playback");
  fireEvent.focus(screen.getByLabelText("Private question"));
  fireEvent.click(button("What should I do next?"));
  expect(screen.getByRole("log").textContent).toContain("Waiting on Approval");
  vi.mocked(api.getSession).mockRejectedValueOnce(new Error("missing"));
  fireEvent.click(screen.getByRole("link", { name: "Open session" }));
  await screen.findByText(/Session unavailable/);
  expect(screen.getByText("Next: Waiting on Approval")).toBeTruthy();
  expect(document.body.textContent).not.toContain("verify playback");
  c.action = { ...c.action, at: now - 5, text: "Send a reminder" };
  await publish({ ...s });
  expect(screen.getByText("Next: Waiting on Approval")).toBeTruthy();
  c.action = { ...c.action, provenance: "userConfirmed" };
  await publish({ ...s });
  expect(screen.getByText("Next: Send a reminder")).toBeTruthy();
});

it("sends corrections only to the current private objective", async () => {
  vi.mocked(api.continuityControl).mockResolvedValue(fixture());
  view();
  fireEvent.click(button("More corrections"));
  fireEvent.change(screen.getByLabelText("Waiting on"), { target: { value: "Review" } });
  fireEvent.change(screen.getByLabelText("Wrong project"), { target: { value: "b".repeat(64) } });
  const split = "2026-01-02T12:30";
  fireEvent.change(screen.getByLabelText("A new objective began at"), { target: { value: split } });
  for (const [name, edit] of [
    ["Pin", { type: "pin", pinned: true }], ["Dismiss", { type: "dismiss", dismissed: true }],
    ["Already done", { type: "done", done: true }], ["Later, 1 hour", { type: "later", until: now + 3_600_000 }],
    ["Save blocker", { type: "waiting", text: "Review" }], ["Split objective", { type: "split", at: Date.parse(split) }],
    ["Link project", { type: "relink", projectId: "b".repeat(64) }],
  ] as const) {
    await act(async () => { fireEvent.click(button(name)); });
    expect(api.continuityControl).toHaveBeenLastCalledWith({ generation: 1, type: "correct", id: "edit", edit });
  }
  expect(mirrored).not.toHaveBeenCalled();
});

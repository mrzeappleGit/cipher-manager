import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { continuity, dispatch, isContinuityDesktop, type Checkpoint, type Fact, type Snapshot } from "../../lib/continuity/client";
import { formatStamp } from "../../lib/format";
import { getSettings } from "../../lib/settings";
import { AutomationIdeas } from "./AutomationIdeas";

vi.mock("../../lib/continuity/client", () => ({ continuity: { get: vi.fn() }, dispatch: vi.fn(), isContinuityDesktop: vi.fn() }));
vi.mock("../../lib/settings", () => ({ getSettings: vi.fn() }));

const now = new Date(2026, 11, 13, 10).getTime();
const meeting = { occurrence: "a".repeat(64), title: "Aurora review", at: now + 3_600_000, who: "" };
const fresh = { enabled: true, status: "fresh", needsReview: false, lastAt: now, canImport: false } as const;
function work(source: string, day: number): Checkpoint {
  const user: Fact = { kind: "user", source, text: "Secret prompt", confidence: "high", provenance: "observed",
    at: new Date(2026, 11, day, 16).getTime(), localRef: "/sessions/" + source };
  return { id: source, revision: 1, projectId: "project-1", projectLabel: "Work / Aurora", lastUserAt: user.at,
    goal: user, action: user, unfinished: user, latest: user, blocker: null, outcome: null,
    dismissed: false, relinked: false, waiting: false, done: false, pinned: false, conflict: false, laterUntil: null };
}
const s: Snapshot = {
  policyRevision: 2, generation: 4, roots: [], grants: [], grantSources: { "project-1": ["claude", "codex"] },
  sources: { claude: fresh, codex: fresh, calendar: fresh }, paused: false, retentionDays: 7, exclusions: [],
  checkpoints: [work("claude", 11), work("codex", 12)], unassigned: [], refreshedFor: null,
  recommendation: { current: null, suggested: null, alternatives: [], reason: "", warnings: [], deadlineWarning: false },
};
const view = (snapshot = s, actingMode = true) => <MemoryRouter>
  <AutomationIdeas snapshot={snapshot} actingMode={actingMode} now={now}/>
</MemoryRouter>;
const button = (name: string) => screen.getByRole("button", { name });
const review = () => fireEvent.click(button("Review permission"));
const confirm = () => fireEvent.click(button("Confirm on this PC"));
const setMode = (actingMode: boolean) => vi.mocked(getSettings).mockReturnValue({ actingMode } as ReturnType<typeof getSettings>);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.mocked(continuity.get).mockReturnValue(s);
  vi.mocked(isContinuityDesktop).mockReturnValue(true);
  vi.mocked(dispatch).mockResolvedValue(s);
  setMode(true);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); });

it("offers manual selection without evidence and hides private suggestions outside desktop or while paused", () => {
  const ui = render(view({ ...s, grantSources: undefined }));
  expect(screen.getByRole("link", { name: /Choose a project/ })).toHaveAttribute("href", "/automations");
  expect(screen.queryByRole("button")).toBeNull();
  ui.rerender(view({ ...s, paused: true }));
  expect(screen.getByText(/Resume private history/)).toBeVisible();
  expect(screen.queryByText(/Aurora/)).toBeNull();
  vi.mocked(isContinuityDesktop).mockReturnValue(false);
  ui.rerender(view());
  expect(ui.container).toBeEmptyDOMElement();
  expect(dispatch).not.toHaveBeenCalled();
});

it("can hide, restore and cancel without granting or retaining edits", () => {
  render(view());
  expect(screen.queryByText(/Secret prompt/)).toBeNull();
  fireEvent.click(button("Hide for this visit"));
  expect(screen.queryByText(/Aurora/)).toBeNull();
  fireEvent.click(button("Show hidden ideas"));
  review();
  fireEvent.click(screen.getByLabelText("Codex"));
  fireEvent.click(button("Cancel"));
  review();
  expect(screen.getByLabelText("Codex")).toBeChecked();
  expect(dispatch).not.toHaveBeenCalled();
});

it("previews edits and sends exactly one constrained request only on final confirmation", async () => {
  let finish!: (value: Snapshot) => void;
  vi.mocked(dispatch).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render(view());
  expect(screen.getByText(/Daily at 4:30 PM/)).toBeVisible();
  review();
  const submit = button("Confirm on this PC");
  const runs = screen.getByRole("spinbutton");
  for (const value of ["0", "1.5", "8"]) {
    fireEvent.change(runs, { target: { value } });
    expect(submit).toBeDisabled();
  }
  fireEvent.change(runs, { target: { value: "2" } });
  fireEvent.click(screen.getByLabelText("Codex"));
  fireEvent.click(screen.getByLabelText("Claude"));
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByLabelText("Codex"));
  fireEvent.change(screen.getByLabelText("Daily time (local)"), { target: { value: "09:35" } });
  const expiresAt = new Date(2026, 11, 20, 10).getTime();
  const allowed = screen.getByText("Reads Codex").parentElement;
  expect(allowed).toHaveTextContent(/Daily at 9:35 AM.*Reads Codex.*2 runs, expires/);
  expect(allowed!.textContent).toContain(formatStamp(expiresAt));
  expect(dispatch).not.toHaveBeenCalled();
  confirm();
  expect(submit).toBeDisabled();
  fireEvent.click(submit);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledWith({ type: "enableGrant", scope: {
    projectId: "project-1", folderId: "private-review", operation: "handoff", sources: ["codex"],
    runLimit: 2, expiresAt, trigger: { type: "daily", minute: 575 },
  } });
  finish(s);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/Permission enabled/));
});

it("does not let a second press confirm a review that just opened", () => {
  render(view());
  const pressed = button("Review permission");
  pressed.focus();
  fireEvent.click(pressed);
  expect(pressed).not.toBeInTheDocument();
  expect(document.activeElement).toBe(screen.getByRole("group", { name: "Review permission" }));
  fireEvent.click(button("Cancel"));
  expect(document.activeElement).toBe(screen.getByRole("region", { name: "Automation ideas" }));
  expect(dispatch).not.toHaveBeenCalled();
});

it("links just the reviewed occurrence and fixes its expiry, calendar access and one-run limit", async () => {
  const linked = { ...s, meetings: [meeting], checkpoints: [s.checkpoints[1]] };
  vi.mocked(continuity.get).mockReturnValue(linked);
  render(view(linked));
  expect(screen.getByText(/Aurora review/)).toHaveTextContent(/15 minutes/);
  review();
  expect(screen.queryByRole("spinbutton")).toBeNull();
  expect(screen.getByText(/Calendar \(required\)/)).toBeVisible();
  confirm();
  await waitFor(() => expect(dispatch).toHaveBeenCalledWith({ type: "enableGrant", scope: {
    projectId: "project-1", folderId: "private-review", operation: "meetingBrief", sources: ["codex", "calendar"],
    runLimit: 1, expiresAt: meeting.at, trigger: { type: "meeting", occurrence: meeting.occurrence, at: meeting.at },
  } }));
});

it("drops edits on changed evidence and keeps them through unrelated refreshes", () => {
  const ui = render(view());
  review();
  fireEvent.click(screen.getByLabelText("Codex"));
  ui.rerender(view({ ...s, generation: 5 }));
  expect(screen.getByLabelText("Codex")).not.toBeChecked();
  ui.rerender(view({ ...s, checkpoints: s.checkpoints.map(c => ({ ...c, revision: 2 })) }));
  expect(screen.queryByText("Confirm on this PC")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent(/changed/);
  expect(dispatch).not.toHaveBeenCalled();
});

it("never substitutes another meeting or approves a brief after its scheduled time", () => {
  const linked = { ...s, meetings: [meeting], checkpoints: [s.checkpoints[1]] };
  render(view(linked));
  for (const change of [{ occurrence: "b".repeat(64) }, { at: meeting.at + 60_000 }, { title: "Aurora standup" }]) {
    review();
    vi.mocked(continuity.get).mockReturnValue({ ...linked, meetings: [{ ...meeting, ...change }] });
    confirm();
  }
  review();
  vi.setSystemTime(meeting.at - 900_000);
  vi.mocked(continuity.get).mockReturnValue({ ...linked,
    sources: { codex: { ...fresh, lastAt: Date.now() }, calendar: { ...fresh, lastAt: Date.now() } } });
  confirm();
  expect(dispatch).not.toHaveBeenCalled();
});

it("checks acting mode, desktop, clock, source scope and live policy again at click time", () => {
  const ui = render(view(s, false));
  review();
  expect(button("Confirm on this PC")).toBeDisabled();
  ui.rerender(view());
  setMode(false);
  confirm();
  setMode(true);
  for (const snapshot of [null, { ...s, paused: true }, { ...s, policyRevision: 3 },
    { ...s, grantSources: {} }, { ...s, checkpoints: [] }, { ...s, sources: {} }]) {
    vi.mocked(continuity.get).mockReturnValue(snapshot);
    review();
    confirm();
    expect(screen.getByRole("status")).toHaveTextContent(/latest sources/);
  }
  vi.mocked(continuity.get).mockReturnValue(s);
  review();
  vi.setSystemTime(now + 600_001);
  confirm();
  expect(dispatch).not.toHaveBeenCalled();
});

it("does not retry a failed or cancelled confirmation", async () => {
  vi.mocked(dispatch).mockRejectedValueOnce(new Error("sensitive failure"));
  render(view());
  review();
  confirm();
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/Couldn't confirm the permission/));
  expect(screen.queryByText(/sensitive failure/)).toBeNull();
  expect(button("Review permission")).toBeEnabled();
  expect(dispatch).toHaveBeenCalledTimes(1);
});

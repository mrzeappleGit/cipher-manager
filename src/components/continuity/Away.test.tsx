import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../../api";
import { dispatch, type Snapshot } from "../../lib/continuity/client";
import { Away } from "./Away";

const { launchJob, notify } = vi.hoisted(() => ({ launchJob: vi.fn(), notify: vi.fn() }));
vi.mock("../../lib/jobs", () => ({ startJob: launchJob }));
vi.mock("../../lib/toast", () => ({ notify: { info: notify, success: notify, error: notify } }));
vi.mock("../../api", () => ({
  isTauri: () => true, isSnapshot: () => false,
  api: { previewExport: vi.fn(), confirmExport: vi.fn(), cancelExport: vi.fn(async () => {}) },
}));
vi.mock("../../lib/continuity/client", async importOriginal => ({
  ...await importOriginal<typeof import("../../lib/continuity/client")>(),
  dispatch: vi.fn().mockResolvedValue({}),
}));
vi.mock("../../lib/settings", () => ({ useSettings: () => ({ actingMode: true }) }));
vi.mock("../../lib/missions", () => ({ useMissions: () => [] }));
const snapshot = {
  grants: [{ id: "a", scope: { operation: "handoff", projectId: "studio" } }],
  checkpoints: [], roots: [], policyRevision: 6, paused: false,
  away: ["saved", "missed", "uncertain", "failed", "cancelled"].map((outcome, i) => ({
    id: String(i), grantId: i ? "b" : "a", at: 1800000000000, reason: "check", outcome,
  })),
} as unknown as Snapshot;
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const show = () => render(<MemoryRouter><Away snapshot={snapshot} /></MemoryRouter>);
it("stays silent and preserves one review after remount", () => {
  show().unmount();
  show();
  expect(screen.getAllByText("Review draft")).toHaveLength(1);
  fireEvent.click(screen.getByText("Show 2 more"));
  for (const label of [/While you were away/, /Missed/, /Uncertain/, /Failed/, /Cancelled/, /approval/i]) {
    expect(screen.getByText(label)).toBeVisible();
  }
  expect(launchJob).not.toHaveBeenCalled();
  expect(notify.mock.calls.length).toBe(0);
  expect(api.previewExport).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Revoke permission"));
  expect(dispatch).toHaveBeenCalledWith({ type: "revokeGrant", id: "a" });
  fireEvent.click(screen.getAllByText("Dismiss")[1]);
  expect(dispatch).toHaveBeenCalledWith({ type: "dismissReceipt", id: "1" });
});
it("keeps the private draft until deletion is confirmed, and the focus in the group", async () => {
  show();
  fireEvent.click(screen.getAllByText("Dismiss")[0]);
  fireEvent.click(screen.getByText("Keep draft"));
  expect(dispatch).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByText("Dismiss")[0]);
  fireEvent.click(screen.getByText("Delete draft"));
  expect(dispatch).toHaveBeenCalledWith({ type: "dismissReceipt", id: "0" });
  await waitFor(() => expect(screen.getByRole("heading", { name: "While you were away" })).toHaveFocus());
});
it("leaves the focus where it has gone before the answer came", async () => {
  let answer!: (s: Snapshot) => void;
  vi.mocked(dispatch).mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
  render(<MemoryRouter><input aria-label="Elsewhere" /><Away snapshot={snapshot} /></MemoryRouter>);
  fireEvent.click(screen.getByText("Revoke permission"));
  screen.getByLabelText("Elsewhere").focus();
  answer(snapshot);
  expect(await screen.findByText("Permission revoked.")).toBeVisible();
  expect(screen.getByLabelText("Elsewhere")).toHaveFocus();
});
it("shows a waiting draft first, and what failed beside its button", async () => {
  const { container } = render(<MemoryRouter><Away snapshot={{ ...snapshot, away: [...snapshot.away!].reverse() }} /></MemoryRouter>);
  expect([...container.querySelectorAll("li")].map(li => li.textContent!.slice(0, 13))).toEqual(["Private draft", "Cancelled, no", "Failed, no dr"]);
  vi.mocked(dispatch).mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(screen.getAllByText("Dismiss")[2]);
  expect((await screen.findByText("Couldn't dismiss this item.")).closest("li")).toBe(container.querySelectorAll("li")[2]);
});
it("keeps an open review when a newer draft pushes it out of the first three", () => {
  const drafts = ["1", "2", "3"].map(id => ({ ...snapshot.away![0], id }));
  const view = (away: Snapshot["away"]) => <MemoryRouter><Away snapshot={{ ...snapshot, away }} /></MemoryRouter>;
  const { rerender } = render(view(drafts));
  screen.getAllByText("Review draft")[2].focus();
  fireEvent.click(screen.getAllByText("Review draft")[2]);
  expect(screen.getByLabelText("Destination")).toBeVisible();
  rerender(view([{ ...drafts[0], id: "new" }, ...drafts]));
  expect(screen.getByLabelText("Destination")).toBeVisible();
  expect(screen.queryByText(/^Show /)).toBeNull();
});
it("reads one draft privately and requires fresh review for export", async () => {
  vi.mocked(api.previewExport).mockResolvedValue({
    token: "once", expiresAt: Date.now() + 300000, payload: { kind: "private", text: "Fixture draft" },
  });
  show();
  fireEvent.click(screen.getByText("Review draft"));
  fireEvent.click(screen.getByText("Preview"));
  expect(await screen.findByText("Fixture draft")).toBeVisible();
  expect(api.previewExport).toHaveBeenCalledWith({ kind: "draft", id: "0", policyRevision: 6 }, { kind: "private" });
  fireEvent.change(screen.getByLabelText("Destination"), {target: {value: "chat"}});
  expect(screen.getByText("Open as chat draft")).toBeDisabled();
  expect(screen.queryByText("Fixture draft")).toBeNull();
  expect(api.confirmExport).not.toHaveBeenCalled();
  expect(launchJob).not.toHaveBeenCalled();
});

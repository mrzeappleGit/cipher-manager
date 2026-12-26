import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { dispatch, type Snapshot } from "../../lib/continuity/client";
import { Grants } from "./Grants";

vi.mock("../../lib/continuity/client", () => ({ dispatch: vi.fn().mockResolvedValue({}) }));
const scope = {
  operation: "handoff", sources: ["codex"], projectId: "studio", folderId: "private-review",
  trigger: { type: "daily", minute: 660 }, runLimit: 3, expiresAt: 1900000000000,
} as const;
const snapshot = {
  generation: 2, paused: false, grantSources: { studio: ["codex"] },
  sources: { codex: {enabled: true, status: "fresh"}, calendar: {enabled: true, status: "fresh"} },
  roots: [{id:"studio",path:"C:/fixture/studio"}], checkpoints: [],
  grants: [{id:"g", revision:1, scope, remaining:2}],
  meetings: [{occurrence:"opaque",title:"Fixture review",at:1890000000000,who:"2 attendees"}],
} as unknown as Snapshot;
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });
it("keeps revoke available when Acting mode is off", async () => {
  render(<Grants snapshot={snapshot} actingMode={false}/>);
  const enable = screen.getByRole("button", { name: "Enable private drafts" });
  const revoke = screen.getByRole("button", { name: "Revoke" });
  expect(enable).toBeDisabled();
  expect(revoke).toBeEnabled();
  expect(screen.getByText(/2 of 3 runs remaining/)).toBeVisible();
  fireEvent.click(revoke);
  await waitFor(() => expect(dispatch).toHaveBeenCalledWith({type:"revokeGrant", id:"g"}));
});
it("requires an explicit meeting, project source and expiry before enabling", async () => {
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(1800000000000);
  render(<Grants snapshot={{...snapshot,grants:[]}} actingMode/>);
  const enable = screen.getByRole("button", { name: "Enable private drafts" });
  const change = (name:string,value:string) => fireEvent.change(screen.getByLabelText(name),{target:{value}});
  expect(enable).toBeDisabled();
  change("Project","studio");
  change("Draft","meetingBrief");
  fireEvent.click(screen.getByLabelText("Codex"));
  change("Expires","2030-01-01T10:00");
  expect(enable).toBeDisabled();
  change("Linked meeting","opaque");
  expect(dispatch).not.toHaveBeenCalled();
  expect(enable).toBeEnabled();
  fireEvent.click(enable);
  await waitFor(() => expect(dispatch).toHaveBeenCalledWith({type:"enableGrant",scope:{
    operation:"meetingBrief",projectId:"studio",sources:["codex","calendar"],folderId:"private-review",
    trigger:{type:"meeting",occurrence:"opaque",at:1890000000000},runLimit:1,expiresAt:new Date("2030-01-01T10:00").getTime()
  }}));
});

it("requires reconfirmation for changes and blocks a stale or paused handoff", async () => {
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(1800000000000);
  const { rerender } = render(<Grants snapshot={snapshot} actingMode/>);
  const enable = screen.getByRole("button", { name: "Enable private drafts" });
  const change = (name:string,value:string) => fireEvent.change(screen.getByLabelText(name),{target:{value}});
  change("Project","studio");
  fireEvent.click(screen.getByLabelText("Codex"));
  change("Daily time (local)","10:15");
  change("Total runs","4");
  change("Expires","2030-01-01T10:00");
  expect(enable).toBeDisabled();
  const revoked = {...snapshot, grants:[]};
  rerender(<Grants snapshot={revoked} actingMode={false}/>);
  expect(enable).toBeDisabled();
  rerender(<Grants snapshot={{...revoked,paused:true}} actingMode/>);
  expect(enable).toBeDisabled();
  rerender(<Grants snapshot={{...revoked, sources:{codex:{...snapshot.sources.codex,status:"stale"}}}} actingMode/>);
  expect(enable).toBeDisabled();
  rerender(<Grants snapshot={revoked} actingMode/>);
  expect(enable).toBeEnabled();
  expect(dispatch).not.toHaveBeenCalled();
  fireEvent.click(enable);
  await waitFor(() => expect(dispatch).toHaveBeenCalledWith({type:"enableGrant",scope:{
    operation:"handoff",projectId:"studio",sources:["codex"],folderId:"private-review",
    trigger:{type:"daily",minute:615},runLimit:4,expiresAt:new Date("2030-01-01T10:00").getTime()
  }}));
});

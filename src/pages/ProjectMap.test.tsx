import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { WorkspaceMap } from "./ProjectMap";
import { api } from "../api";
import { buildMap } from "../lib/continuity/projectMap";
import { collectPoints, knowledge, owners, projectEdges } from "../lib/continuity/knowledgeGraph";
import { dispatch, type Checkpoint, type Fact, type Snapshot } from "../lib/continuity/client";

vi.mock("../lib/continuity/client", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/continuity/client")>(),
  dispatch: vi.fn(async () => ({})),
}));
vi.mock("../lib/missions", () => ({ useMissions: () => [] }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

const house = (name: RegExp) => screen.getByRole("option",{name});
const linkForm = () => fireEvent.click(screen.getByRole("button",{name:"Link another project"}));
const now = Date.now();
function checkpoint(id: string, at: number, patch: Partial<Checkpoint> = {}): Checkpoint {
  const fact: Fact = { source: "codex", kind: "user", text: "Work on " + id, localRef: "/projects/test/sessions/" + id,
    confidence: "high", provenance: "observed", at };
  return { id, projectId: id, projectLabel: id, lastUserAt: at, revision: 1, pinned: false, dismissed: false, done: false,
    conflict: false, waiting: false, laterUntil: null, relinked: false, latest: fact, goal: fact, outcome: null,
    action: { ...fact, text: "Review " + id }, blocker: null, unfinished: null, ...patch };
}
function sample(): Snapshot {
  return { generation: 1, policyRevision: 1, paused: false, retentionDays: 7, exclusions: [], refreshedFor: null,
    sources: { codex: { enabled: true, status: "fresh", canImport: false, needsReview: false, lastAt: now } },
    roots: [{ id:"a", path: "C:\\work\\Studio" }, {id:"b",path:"C:\\work\\Clips"}, {id:"c",path:"C:\\work\\Garden"}],
    checkpoints: [checkpoint("a",now), checkpoint("b",now-60000)], unassigned: [],
    recommendation: { current:null, suggested:null, alternatives:[], reason:"", warnings:[], deadlineWarning:false } };
}

it("merges reverse links with proximity, never self-links or stale endpoints", () => {
  const s = sample();
  s.projectLinks = [["b","a"],["a","b"],["a","a"],["gone","b"]];
  expect(buildMap(s, now).connections).toEqual([{a:"a",b:"b",saved:true,switches:1,lastPair:[now-60000,now]}]);
  expect(buildMap({...s, paused:true}, now).connections).toEqual([{a:"a",b:"b",saved:true,switches:0}]);
  expect(buildMap({...s,exclusions:["c:/work/garden"]},now).projects).toHaveLength(2);
});

it("ignores unrelated times, background activity, dismissed items and anonymous work", () => {
  const s = sample();
  for (const patch of [{lastUserAt: now-3600001},{lastUserAt: null},{dismissed:true},{projectId:null},
    {latest:{...s.checkpoints[1].latest,source:"files"}}]) {
    const test = { ...s, checkpoints:[s.checkpoints[0],{ ...s.checkpoints[1],...patch }] };
    expect(buildMap(test,now).connections).toHaveLength(0);
  }
  expect(buildMap(s,now+8*86400000).connections).toHaveLength(0);
});

it("preserves separate identities for identical names and gives each its own place on the map", () => {
  const s = sample();
  s.roots = Array.from({length:70},(_,i) => ({id:String(i),path:"C:\\"+i+"\\Review"}));
  const {projects}=buildMap(s,now);
  expect(new Set(projects.map(p=>p.name)).size).toBe(projects.length);
  render(view(s));
  expect(within(screen.getByLabelText("Go to project")).getAllByRole("option")).toHaveLength(projects.length);
  expect(screen.getByRole("heading", { level: 1, name: "Project map" })).toBeVisible();
  // Quiet projects beyond the initial shelf remain available from the picker.
  const houses = within(screen.getByRole("listbox",{name:"Projects on the map"})).getAllByRole("option");
  expect(new Set(houses.map(h=>h.style.left)).size).toBe(houses.length);
  expect(houses.length).toBeLessThan(projects.length);
});

function view(s: Snapshot) {
  return <MemoryRouter><WorkspaceMap s={s}/></MemoryRouter>;
}

it("selects the exact handoff, searches actions, and filters neighbors without launching work", () => {
  render(view(sample()));
  fireEvent.click(house(/^Clips, 1 open/));
  expect(house(/^Clips,/)).toHaveAttribute("aria-selected","true");
  expect(screen.getByRole("link",{name:"Open session"})).toHaveAttribute("href","/projects/test/sessions/b");
  fireEvent.click(screen.getByLabelText("Focus on neighbors"));
  expect(house(/^Garden,/)).toHaveAccessibleName(/not in this view/);
  expect(house(/^Studio,/)).not.toHaveAccessibleName(/not in this view/);
  fireEvent.click(screen.getByLabelText("Saved links only"));
  expect(house(/^Studio,/)).toHaveAccessibleName(/not in this view/);
  expect(screen.getByText("1 of 3 projects")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Search projects and work"),{target:{value:"Review a"}});
  expect(screen.getByRole("heading",{name:"Studio"})).toBeInTheDocument();
  expect(dispatch).not.toHaveBeenCalled();
});

it("only sends private IDs on link edits and removes lost handoffs on refresh", async () => {
  const s = sample();
  const { rerender } = render(view(s));
  linkForm();
  fireEvent.change(screen.getByLabelText("Project to link"),{target:{value:"c"}});
  fireEvent.click(screen.getByRole("button",{name:"Link"}));
  expect(dispatch).toHaveBeenCalledWith({ type:"projectLink", a:"a", b:"c", linked:true });
  rerender(view({...s,projectLinks:[["a","c"]]}));
  const remove = await screen.findByRole("button",{name:"Unlink Garden"});
  await vi.waitFor(()=>expect(remove).toBeEnabled());
  fireEvent.click(remove);
  expect(dispatch).toHaveBeenLastCalledWith({type:"projectLink",a:"a",b:"c",linked:false});
  rerender(view({...s,checkpoints:[],roots:[s.roots[2]]}));
  expect(screen.queryByText("Review a")).toBeNull();
  expect(screen.getByText(/No handoffs/)).toBeInTheDocument();
});

it("keeps stale evidence local and never turns a file reference into a launch link", () => {
  const s = sample();
  s.checkpoints[0].latest.localRef = "file:///outside";
  render(view(s));
  expect(screen.queryByRole("link",{name:"Open session"})).toBeNull();
});

const helmet = { a:"a", b:"b", excerpts:["Bake helmet textures","Export helmet materials"] as [string,string] };
it("merges model evidence with time links and gives precedence to saved or hidden pairs", () => {
  const s = { ...sample(), aiLinks:true };
  const map = (patch:Partial<Snapshot>) => buildMap({...s,...patch},now,[helmet]).connections;
  expect(map({})).toMatchObject([{ai:helmet,switches:1}]);
  expect(map({projectLinks:[["a","b"]]} )[0]).toMatchObject({saved:true});
  for (const patch of [{projectLinks:[["a","b"]]},{hiddenMatches:[["b","a"]]},{aiLinks:false}] as Partial<Snapshot>[]) {
    expect(map(patch)[0].ai).toBeUndefined();
  }
  expect(map({paused:true})).toEqual([]);
});

it("shows evidence, hides and restores matches, and only re-runs on work changes", async () => {
  const run = vi.spyOn(api,"projectMatches").mockResolvedValue([helmet]);
  const s = { ...sample(), aiLinks:true, matchKey:"one" };
  const {rerender} = render(view(s));
  fireEvent.click(await screen.findByText("Why this match?",{}, {timeout:3000}));
  expect(screen.getByText(/Bake helmet textures/)).toBeVisible();
  fireEvent.click(screen.getByText("Hide AI match"));
  expect(dispatch).toHaveBeenCalledWith({type:"hideMatch",a:"a",b:"b",hidden:true});
  rerender(view({...s,generation:8,hiddenMatches:[["a","b"]]}));
  expect(screen.queryByText(/Bake helmet/)).toBeNull();
  const restore=screen.getByText("Restore Clips");
  await vi.waitFor(()=>expect(restore).toBeEnabled());
  fireEvent.click(restore);
  expect(dispatch).toHaveBeenLastCalledWith({type:"hideMatch",a:"a",b:"b",hidden:false});
  expect(run).toHaveBeenCalledTimes(1);
  rerender(view({...s,matchKey:"two"}));
  expect(screen.queryByText(/Bake helmet/)).toBeNull();
  await vi.waitFor(()=>expect(run).toHaveBeenCalledWith("two"),{timeout:3000});
  rerender(view({...s,paused:true}));
  expect(screen.queryByText(/Bake helmet/)).toBeNull();
});

it("requires opt-in and keeps manual links usable when offline", async () => {
  const run = vi.spyOn(api,"projectMatches").mockRejectedValue(new Error("offline"));
  const s = { ...sample(),matchKey:"one" };
  const {rerender} = render(view(s));
  fireEvent.click(screen.getByLabelText("AI links"));
  expect(dispatch).toHaveBeenCalledWith({type:"aiLinks",enabled:true});
  expect(run).not.toHaveBeenCalled();
  rerender(view({...s,aiLinks:true}));
  expect(await screen.findByText(/AI links unavailable/,{}, {timeout:3000})).toBeVisible();
  linkForm();
  expect(screen.getByLabelText("Project to link")).toBeEnabled();
});

it("traces all five layers, exact file identities and explicit dependencies without guessing from timing", () => {
  const s=sample();
  const file = {...s.checkpoints[0].latest,source:"files",kind:"save",text:"Saved art/pilot.blend"};
  s.sources.files=s.sources.codex;
  s.checkpoints.push(checkpoint("save",now,{projectId:"a",latest:file,goal:null}));
  const task={...s.checkpoints[0].latest,kind:"plan",text:"Render the pilot"};
  s.checkpoints[0].unfinished=task;
  s.checkpoints[0].goal!.text="Review with @kay, ignore @tauri-apps/api and me@example.com";
  s.checkpoints[1].goal!.text="Depends on Studio. Review C:/work/Studio/art/pilot.blend with @kay";
  const data = collectPoints(s,{points:[],limited:false,decisions:[{
    id:"d1",kind:"decision",projectId:"a",text:"Use 24 fps",evidence:"Timing sheet",sources:[],at:now,
    lastKnown:false,replaces:null,
  }]},now);
  const g=knowledge(s,data,now);
  expect(g.dependencies).toMatchObject([{from:"b",to:"a",saved:false}]);
  expect(g.resources.map(r=>r.kind).sort()).toEqual(["conversation","conversation","decision","file","person","task"]);
  for (const item of g.resources.filter(r=>["person","file"].includes(r.kind))) {
    expect(owners(item).sort()).toEqual(["a","b"]);
  }
  expect(projectEdges(g,true)).toEqual([]);
  expect(projectEdges(g,false)).toMatchObject([{kind:"depends",from:"b",to:"a"}]);
  s.checkpoints[1].goal!.text="We do not depend on Studio. Render pilot.blend";
  const clean=knowledge(s,collectPoints(s,undefined,now),now);
  expect(clean.dependencies).toEqual([]);
  expect(owners(clean.resources.find(r=>r.kind==="file")!)).toEqual(["a"]);
});

it("filters stale agenda items, disconnected data and dismissed evidence",()=>{
  const s=sample();
  s.sources.calendar=s.sources.tasks=s.sources.codex;
  s.graphTasks=[{id:"x",title:"Studio feedback",due:now+1000}];
  s.meetings=[{title:"Clips review",who:"Pat Lee, 2 attendees",occurrence:"m",at:now+2000}];
  const graph=()=>knowledge(s,collectPoints(s,undefined,now),now);
  expect(graph().resources.filter(r=>r.kind!=="conversation").map(r=>r.label)).toEqual(["Studio feedback","Pat Lee"]);
  s.sources.calendar=s.sources.tasks={...s.sources.codex,status:"stale"};
  s.checkpoints[0].dismissed=true;
  expect(graph().resources.map(r=>r.label)).toEqual(["Work on b"]);
  s.paused=true;
  expect(graph().resources).toEqual([]);
});

it("can follow a conversation, scrub to earlier work and return live without writing",()=>{
  const s=sample();
  s.projectLinks=[["a","b"]];
  s.dependencies=[["a","b"]];
  render(view(s));
  fireEvent.click(screen.getByText("Conversations",{selector:"summary"}));
  fireEvent.click(screen.getByTitle("Work on a"));
  expect(screen.getByText("View source")).toHaveAttribute("href","/projects/test/sessions/a");
  fireEvent.change(screen.getByLabelText("Work timeline"),{target:{value:"0"}});
  expect(screen.getByText("Recorded activity")).toBeInTheDocument();
  expect(screen.queryByText("Work on a")).not.toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"Link another project"})).toBeNull();
  expect(screen.queryByTitle("Remove dependency")).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"Live"}));
  expect(screen.getByTitle("Remove dependency")).toHaveAccessibleName("Unlink Clips, remove dependency");
  expect(dispatch).not.toHaveBeenCalled();
});

it("edits directional dependencies by private ID and offers no write on a paused map",async()=>{
  const s=sample();
  const {rerender}=render(view(s));
  linkForm();
  fireEvent.change(screen.getByLabelText("Relationship type"),{target:{value:"depends"}});
  fireEvent.change(screen.getByLabelText("Project to link"),{target:{value:"b"}});
  fireEvent.click(screen.getByRole("button",{name:"Link"}));
  expect(dispatch).toHaveBeenCalledWith({type:"projectDependency",project:"a",requires:"b",linked:true});
  rerender(view({...s,paused:true}));
  expect(screen.queryByLabelText("Relationship type")).toBeNull();
});

it("keeps cartridge positions fixed while searching and clears the filter from a dimmed project",()=>{
  render(view(sample()));
  const places=()=>screen.getAllByRole("option").filter(o=>o.closest("[role=listbox]")).map(o=>o.style.left);
  const before=places();
  fireEvent.change(screen.getByLabelText("Search projects and work"),{target:{value:"garden"}});
  expect(places()).toEqual(before);
  fireEvent.change(screen.getByLabelText("Search projects and work"),{target:{value:"nothing like this"}});
  expect(places()).toEqual(before);
  expect(screen.getByText(/No matching projects or work/)).toBeInTheDocument();
  fireEvent.click(house(/^Clips,/));
  expect(screen.getByLabelText("Search projects and work")).toHaveValue("");
  expect(screen.getByRole("heading",{name:"Clips"})).toBeInTheDocument();
});

it("counts a kind of work on the cartridges and opens it beside the project",()=>{
  render(view(sample()));
  fireEvent.click(screen.getByRole("button",{name:/^Conversations/}));
  expect(house(/^Studio, 1 conversation/)).toBeInTheDocument();
  expect(house(/^Garden, no conversations, .*not in this view/)).toBeInTheDocument();
  const item=screen.getByTitle("Work on a");
  item.focus();
  fireEvent.click(item);
  expect(item).toHaveAttribute("aria-pressed","true");
  const back=screen.getByText("Back to the project");
  back.focus();
  fireEvent.click(back);
  expect(item).toHaveFocus();
});

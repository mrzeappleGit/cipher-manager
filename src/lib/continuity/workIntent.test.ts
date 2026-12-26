import { expect, it } from "vitest";
import { workIntent } from "./workIntent";

const projects = [
  { id: "a", name: "Atlas" },
  { id: "b", name: "Atlas-UI" },
  { id: "c", name: "Café (Web)" },
  { id: "d", name: "Work" },
  { id: "e", name: "Next" },
  { id: "f", name: "On" },
];

it.each([
  ["Give me a work brief", ["current", "left", "blockers", "next"]],
  ["What am I working on?", ["current"]],
  ["What’s in progress right now?", ["current"]],
  ["What's on my plate?", ["current"]],
  ["Where did I leave off?", ["left"]],
  ["where were we", ["left"]],
  ["What was I working on last time?", ["left"]],
  ["Where did I leave things?", ["left"]],
  ["What did I do last?", ["left"]],
  ["What’s blocking me?", ["blockers"]],
  ["What are we waiting for?", ["blockers"]],
  ["What's holding me up?", ["blockers"]],
  ["What’s blocking progress?", ["blockers"]],
  ["Show me my current blockers", ["blockers"]],
  ["What should I do next?", ["next"]],
  ["What should we work on?", ["next"]],
  ["What do I need to do?", ["next"]],
  ["What's left?", ["next"]],
  ["What is left to do?", ["next"]],
  ["What should I finish next?", ["next"]],
  ["What still needs to be done?", ["next"]],
  ["Where did I leave off and what should I do next?", ["left", "next"]],
  ["Next steps, blockers and current work?", ["current", "blockers", "next"]],
])("understands %s without inventing a project or keywords", (q, topics) => {
  expect(workIntent(q, projects, "")).toEqual({ topics, project: "", terms: [] });
});

it.each(["What did I finish?", "What have we accomplished?", "What’s done?", "What did we ship?",
  "Which tasks are complete?", "What have I completed?"])("requests completed results for %s", q => {
  expect(workIntent(q, projects, ""))
    .toEqual({ topics: ["left"], project: "", terms: [], completedOnly: true });
});

it("keeps completion requests separate from next steps in a combined question", () => {
  expect(workIntent("What did I finish in Atlas and what's next?", projects, ""))
    .toEqual({ topics: ["left", "next"], project: "a", terms: [], completedOnly: true });
});

it("takes whole project names, preferring the longest and tolerating punctuation", () => {
  expect(workIntent("Atlas?", projects, "")).toEqual({ topics: ["current"], project: "a", terms: [] });
  expect(workIntent("status of ATLAS", projects, "")).toEqual({ topics: ["current"], project: "a", terms: [] });
  expect(workIntent("what's next for Atlas UI?", projects, "")).toEqual({ topics: ["next"], project: "b", terms: [] });
  expect(workIntent("What’s blocking Café / Web?", projects, "c"))
    .toEqual({ topics: ["blockers"], project: "c", terms: [] });
  expect(workIntent("What’s next for AtlasX?", projects, ""))
    .toEqual({ topics: ["next"], project: "", terms: ["atlasx"] });
  expect(workIntent("status of project Work", projects, "").project).toBe("d");
});

it("keeps residual search terms and never drops a project selection", () => {
  expect(workIntent("What’s blocking shader compilation?", projects, "a"))
    .toEqual({ topics: ["blockers"], project: "a", terms: ["shader", "compilation"] });
  expect(workIntent("Find the OAuth callback in Atlas. OAuth?", projects, ""))
    .toEqual({ topics: [], project: "a", terms: ["oauth", "callback"] });
  expect(workIntent("What's next for project Atlas, shader compilation?", projects, ""))
    .toEqual({ topics: ["next"], project: "a", terms: ["shader", "compilation"] });
  expect(workIntent("What did we decide about TLS 1.3?", projects, "").terms).toContain("tls");
  expect(workIntent("status of project Missing", projects, "").issue).toBeTruthy();
});

it("stops on a stale selection, a conflict, or multiple named projects", () => {
  for (const [question, selected] of [["status of Atlas", "stale"], ["status of Atlas", "b"],
    ["status of Atlas and Atlas UI", ""], ["Atlas UI and Atlas", "b"]]) {
    const intent = workIntent(question, projects, selected);
    expect(intent.issue).toBeTruthy();
    expect(intent.project).toBe(selected);
  }
});

it("requires disambiguation for duplicate names unless the selection resolves them", () => {
  for (const [first, second] of [["Studio (1)", "Studio (2)"], ["Studio (abcdef)", "Studio (ghijkl)"],
    ["Studio", "STUDIO"]]) {
    const duplicates = [{ name: first, id: "abcdef1" }, { name: second, id: "ghijkl2" }];
    expect(workIntent("status of Studio", duplicates, "").issue).toBeTruthy();
    expect(workIntent("status of Studio", duplicates, "ghijkl2"))
      .toEqual({ topics: ["current"], project: "ghijkl2", terms: [] });
    if (first !== "Studio") expect(workIntent("status of " + first, duplicates, ""))
      .toEqual({ topics: ["current"], project: "abcdef1", terms: [] });
  }
});

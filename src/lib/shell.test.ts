import { beforeEach, expect, it, vi } from "vitest";
import type { ShellMsg } from "./shell";

const ai = vi.hoisted(() => ({
  anthropicMessages: vi.fn(),
  runPrompt: vi.fn(),
  isProviderReady: vi.fn(() => true),
}));
const config = vi.hoisted(() => ({ value: { provider: "anthropic", actingMode: true, models: { anthropic: "model-a" } } }));
const tools = vi.hoisted(() => {
  const schema = { type: "object", properties: {} };
  const draft = { name: "draft", description: "", input_schema: schema, tier: "draft", run: vi.fn(async () => "draft saved") };
  const list = [
    { name: "echo", description: "", input_schema: schema, tier: "read", run: vi.fn(async () => "echoed") },
    draft,
    { name: "poke", description: "", input_schema: schema, tier: "act", run: vi.fn(async () => "poked") },
    {
      name: "launch",
      description: "",
      input_schema: schema,
      tier: "confirm",
      summary: () => "launch the thing",
      run: vi.fn(async () => ({ text: "Started job j1.", jobId: "j1" })),
    },
    {
      name: "boom",
      description: "",
      input_schema: schema,
      tier: "read",
      run: vi.fn(async () => {
        throw new Error("kaput");
      }),
    },
    {
      name: "shaky",
      description: "",
      input_schema: schema,
      tier: "confirm",
      summary: () => {
        throw new Error("bad summary");
      },
      run: vi.fn(async () => "never"),
    },
  ];
  return { list, draftRun: draft.run, byName: new Map(list.map((t) => [t.name, t])) };
});
const backend = vi.hoisted(() => ({ loadAppState: vi.fn(async (): Promise<string | null> => null), snapshot: false }));
// A mirror whose saves land only when the test releases them.
const sim = vi.hoisted(() => {
  const o = {
    waiters: [] as Array<() => void>,
    saving: Promise.resolve() as Promise<void>,
    cur: (() => "") as () => string,
    hold: false,
    disk: null as string | null,
    appliers: new Map<string, (raw: string) => void>(),
    release() {
      o.disk = o.cur();
      o.waiters.splice(0).forEach((w) => w());
    },
  };
  return o;
});
const jobsStore = vi.hoisted(() => ({
  listeners: [] as Array<() => void>,
  jobs: [] as Array<{ id: string; label: string; status: string; output: string; recoveryError?: string }>,
}));

vi.mock("./ai", () => ai);
vi.mock("../api", () => ({ api: backend, isSnapshot: () => backend.snapshot }));
vi.mock("./settings", () => ({ getSettings: () => config.value }));
vi.mock("./appState", () => ({
  mirrorAppState: (key: string, apply: (raw: string) => void, cur: () => string) => {
    sim.cur = cur;
    sim.appliers.set(key, apply);
    return {
      ready: Promise.resolve(),
      flush: () => sim.saving,
      onPersist: () => {
        if (!sim.hold) return;
        sim.saving = new Promise<void>((res) => sim.waiters.push(res));
      },
    };
  },
}));
vi.mock("./meetingRec", () => ({ myNames: () => ["Alex"] }));
vi.mock("./speech", () => ({ speak: vi.fn(async () => {}) }));
vi.mock("./jobs", () => ({
  subscribeJobs: (l: () => void) => {
    jobsStore.listeners.push(l);
    return () => {};
  },
  jobsSnapshot: () => ({ jobs: jobsStore.jobs }),
}));
vi.mock("./shellTools", () => ({
  SHELL_TOOLS: tools.list,
  TOOLS_BY_NAME: tools.byName,
  tierOf: (t: { tier: string }) => t.tier,
}));

type Sent = { messages: Array<{ role: string; content: Array<Record<string, unknown>> }> };
const reply = (stop_reason: string, ...content: Array<Record<string, unknown>>) => ({ stop_reason, content });
const text = (t: string) => ({ type: "text", text: t });
const use = (id: string, name: string) => ({ type: "tool_use", id, name, input: {} });
const sent = (n: number) => ai.anthropicMessages.mock.calls[n][0] as Sent;
const run = (name: string) => tools.byName.get(name)!.run;
const load = () => import("./shell");

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  ai.anthropicMessages.mockReset();
  sim.hold = false;
  sim.saving = Promise.resolve();
  sim.waiters = [];
  sim.appliers.clear();
  backend.loadAppState.mockReset();
  backend.loadAppState.mockResolvedValue(null);
  backend.snapshot = false;
  config.value = { provider: "anthropic", actingMode: true, models: { anthropic: "model-a" } };
  for (const t of tools.list) t.run.mockClear();
  jobsStore.listeners = [];
  jobsStore.jobs = [];
});

it("runs a read tool and stores the final answer", async () => {
  const shell = await load();
  ai.anthropicMessages
    .mockResolvedValueOnce(reply("tool_use", text("Checking."), use("t1", "echo")))
    .mockResolvedValueOnce(reply("end_turn", text("**All** good.")));
  const r = await shell.send("status?");
  expect(run("echo")).toHaveBeenCalledOnce();
  expect(sent(1).messages.at(-1)).toEqual({
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "t1", content: "echoed" }],
  });
  expect(r).toEqual({ text: "All good.", pending: null, followUp: false });
});

it("refuses act tools while Acting mode is off", async () => {
  config.value.actingMode = false;
  const shell = await load();
  ai.anthropicMessages
    .mockResolvedValueOnce(reply("tool_use", use("t1", "poke")))
    .mockResolvedValueOnce(reply("end_turn", text("Can't.")));
  await shell.send("poke it");
  expect(run("poke")).not.toHaveBeenCalled();
  expect(sent(1).messages.at(-1)!.content[0]).toMatchObject({ tool_use_id: "t1", is_error: true });
});

it("pauses on a confirm tool until approved", async () => {
  const shell = await load();
  ai.anthropicMessages
    .mockResolvedValueOnce(reply("tool_use", use("t1", "launch")))
    .mockResolvedValueOnce(reply("end_turn", text("Launched.")));
  const r = await shell.send("launch it");
  expect(r).toEqual({ text: "Want me to launch the thing?", pending: "launch the thing", followUp: true });
  expect(ai.anthropicMessages).toHaveBeenCalledOnce();
  expect(run("launch")).not.toHaveBeenCalled();
  const done = await shell.approve();
  expect(run("launch")).toHaveBeenCalledOnce();
  expect(sent(1).messages.at(-1)!.content[0]).toMatchObject({ tool_use_id: "t1", content: "Started job j1." });
  expect(done.text).toBe("Launched.");
  expect(shell.shellState().jobs).toEqual([{ id: "j1", voice: false }]);
  expect(shell.getPending()).toBeNull();
});

it("sends a declined result when denied", async () => {
  const shell = await load();
  ai.anthropicMessages
    .mockResolvedValueOnce(reply("tool_use", use("t1", "launch")))
    .mockResolvedValueOnce(reply("end_turn", text("Okay, I won't.")));
  await shell.send("launch it");
  await shell.deny();
  expect(run("launch")).not.toHaveBeenCalled();
  expect(sent(1).messages.at(-1)!.content[0]).toEqual({
    type: "tool_result",
    tool_use_id: "t1",
    content: "The user declined.",
    is_error: true,
  });
});

it("auto-denies a pending approval when the user moves on", async () => {
  const shell = await load();
  ai.anthropicMessages
    .mockResolvedValueOnce(reply("tool_use", use("t1", "launch")))
    .mockResolvedValueOnce(reply("end_turn", text("Sure.")));
  await shell.send("launch it");
  await shell.send("never mind");
  const last = sent(1).messages.at(-1)!;
  expect(last.role).toBe("user");
  expect(last.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1", is_error: true });
  expect(last.content.at(-1)).toEqual(text("never mind"));
  expect(run("launch")).not.toHaveBeenCalled();
});

it("stops after 8 steps", async () => {
  const shell = await load();
  let n = 0;
  ai.anthropicMessages.mockImplementation(async () => reply("tool_use", use(`t${n++}`, "echo")));
  const r = await shell.send("loop forever");
  expect(ai.anthropicMessages).toHaveBeenCalledTimes(8);
  expect(r.text).toMatch(/Stopped after 8 steps/);
});

it("never starts the context window on a tool result", async () => {
  const { trimContext } = await load();
  const msgs = [
    { role: "user", content: [text("old")] },
    { role: "assistant", content: [use("a", "echo")] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "x" }] },
    { role: "assistant", content: [text("done")] },
    { role: "user", content: [text("new")] },
    { role: "assistant", content: [text("reply")] },
  ] as ShellMsg[];
  expect(trimContext(msgs, 4)[0].content[0]).toEqual(text("new"));
  expect(trimContext(msgs, 1)[0].content[0]).toEqual(text("new"));
  expect(trimContext(msgs, 6)).toBe(msgs);
});

it("turns a tool error into an is_error result and keeps going", async () => {
  const shell = await load();
  ai.anthropicMessages
    .mockResolvedValueOnce(reply("tool_use", use("t1", "boom")))
    .mockResolvedValueOnce(reply("end_turn", text("It broke.")));
  const r = await shell.send("break");
  expect(sent(1).messages.at(-1)!.content[0]).toEqual({
    type: "tool_result",
    tool_use_id: "t1",
    content: "kaput",
    is_error: true,
  });
  expect(r.text).toBe("It broke.");
});

it("holds a finished-job note until the turn settles", async () => {
  const shell = await load();
  ai.anthropicMessages
    .mockResolvedValueOnce(reply("tool_use", use("t1", "launch")))
    .mockResolvedValueOnce(reply("end_turn", text("Started.")));
  await shell.send("launch it");
  await shell.approve();
  ai.anthropicMessages
    .mockImplementationOnce(async () => {
      jobsStore.jobs = [{ id: "j1", label: "Thing", status: "done", output: "all done" }];
      jobsStore.listeners.forEach((l) => l());
      return reply("tool_use", use("t2", "echo"));
    })
    .mockResolvedValueOnce(reply("end_turn", text("ok")));
  await shell.send("anything else?");
  const turnTwo = sent(3).messages;
  expect(turnTwo.at(-1)!.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t2" });
  expect(JSON.stringify(turnTwo)).not.toContain("[Job");
  expect(shell.shellState().messages.at(-1)).toMatchObject({ role: "user", meta: { job: "j1" } });
  expect(shell.shellState().jobs).toEqual([]);
});

it("skips an empty reply instead of storing it", async () => {
  const shell = await load();
  ai.anthropicMessages.mockResolvedValueOnce(reply("end_turn", text("")));
  const r = await shell.send("hi");
  expect(r.text).toBe("Done.");
  expect(shell.shellState().messages).toEqual([{ role: "user", content: [text("hi")] }]);
});

it("retry closes a dangling tool call", async () => {
  const shell = await load();
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("t1", "shaky")));
  await shell.send("go").catch(() => {});
  expect(shell.shellState().error).toBe("bad summary");
  ai.anthropicMessages.mockResolvedValueOnce(reply("end_turn", text("Recovered.")));
  const r = await shell.retry();
  expect(sent(1).messages.at(-1)!.content[0]).toEqual({
    type: "tool_result",
    tool_use_id: "t1",
    content: "The turn was interrupted.",
    is_error: true,
  });
  expect(r.text).toBe("Recovered.");
});

it("keeps horizontal rules in spoken text", async () => {
  const { despan } = await load();
  const result = despan("a\n---\nb\n---\nc");
  expect(result).toContain("b");
});

it("caps the stored thread at 200 messages, starting on a plain user message", async () => {
  const shell = await load();
  ai.anthropicMessages.mockResolvedValue(reply("end_turn", text("ok")));
  for (let i = 0; i < 120; i++) await shell.send(`m${i}`);
  const msgs = shell.shellState().messages;
  expect(msgs.length).toBeLessThanOrEqual(200);
  expect(msgs[0].role).toBe("user");
  expect(msgs[0].content.every((b) => b.type === "text")).toBe(true);
});

it("picks up another client's turns before sending", async () => {
  const shell = await load();
  const disk = {
    messages: [
      { role: "user", content: [text("from phone")] },
      { role: "assistant", content: [text("phone reply")] },
    ],
    pending: null,
    jobs: [],
  };
  backend.loadAppState.mockResolvedValue(JSON.stringify(disk));
  ai.anthropicMessages.mockResolvedValueOnce(reply("end_turn", text("ok")));
  await shell.send("next");
  const flat = JSON.stringify(sent(0).messages);
  expect(flat.indexOf("from phone")).toBeGreaterThanOrEqual(0);
  expect(flat.indexOf("phone reply")).toBeLessThan(flat.indexOf("next"));
});

it("waits for its own save before pulling, so the last reply survives", async () => {
  const shell = await load();
  sim.hold = true;
  ai.anthropicMessages.mockResolvedValue(reply("end_turn", text("reply one")));
  const first = shell.send("one");
  await vi.waitFor(() => expect(sim.waiters.length).toBeGreaterThan(0));
  sim.release(); // let turn one's first saves land so send can finish
  await first;
  sim.hold = true;
  const stale = JSON.stringify({ messages: [{ role: "user", content: [text("one")] }], pending: null, jobs: [] });
  backend.loadAppState.mockImplementation(async () => sim.disk ?? stale);
  sim.saving = new Promise<void>((res) => sim.waiters.push(res));
  sim.disk = stale;
  const second = shell.send("two");
  await new Promise((r) => setTimeout(r, 10));
  sim.release();
  await second;
  expect(JSON.stringify(sent(1).messages)).toContain("reply one");
});

it("does not approve a pending call the user never saw", async () => {
  const shell = await load();
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("t1", "launch")));
  await shell.send("launch it");
  const other = { toolUseId: "t9", name: "launch", input: {}, summary: "x", voice: false };
  backend.loadAppState.mockResolvedValue(
    JSON.stringify({ messages: [{ role: "user", content: [text("hi")] }], pending: other, jobs: [] })
  );
  const r = await shell.approve();
  expect(r.text).toBe("");
  expect(run("launch")).not.toHaveBeenCalled();
  expect(shell.shellState().busy).toBe(false);
});

it("refuses approval when the provider or model changed", async () => {
  const shell = await load();
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("t1", "launch")));
  await shell.send("launch it");
  config.value.models.anthropic = "model-b";
  await shell.approve();
  expect(run("launch")).not.toHaveBeenCalled();
  expect(shell.getPending()).toBeNull();
  expect(shell.shellState().error).toMatch(/changed/i);
});

it("refuses approval if disk changes the arguments under the same call ID", async () => {
  const shell = await load();
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("t1", "launch")));
  await shell.send("launch it");
  const current = JSON.parse(JSON.stringify(shell.shellState()));
  current.pending.input = { different: true };
  backend.loadAppState.mockResolvedValue(JSON.stringify(current));
  await shell.approve();
  expect(run("launch")).not.toHaveBeenCalled();
  expect(shell.getPending()).toBeNull();
});

it("isolates persisted mission threads from general chat and invalidates old approvals", async () => {
  const shell = await load();
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("t1", "launch")));
  await shell.send("general message");
  await shell.activateConversation("m123", "Mission context");
  expect(shell.shellState().messages).toEqual([]);
  await shell.approve();
  expect(run("launch")).not.toHaveBeenCalled();
  ai.anthropicMessages.mockResolvedValueOnce(reply("end_turn", text("mission answer")));
  await shell.send("mission message");
  expect(JSON.stringify(sent(1))).not.toContain("general message");
  expect((sent(1) as Sent & { system: string }).system).toContain("Mission context");
  expect(localStorage.getItem("cipher-manager.shell-mission-m123")).toContain("mission message");
  await shell.activateConversation();
  expect(JSON.stringify(shell.shellState().messages)).toContain("general message");
  expect(JSON.stringify(shell.shellState().messages)).not.toContain("mission message");
  expect(shell.getPending()).toBeNull();
});

it("refuses switching a conversation while a provider request is in flight", async () => {
  const shell = await load();
  let finish!: (value: unknown) => void;
  ai.anthropicMessages.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const turn = shell.send("wait");
  await vi.waitFor(() => expect(ai.anthropicMessages).toHaveBeenCalledOnce());
  await expect(shell.activateConversation("m456")).rejects.toThrow(/working|running|busy/i);
  finish(reply("end_turn", text("done")));
  await turn;
});

it("invalidates pending approval when mission context changes", async () => {
  const shell = await load();
  await shell.activateConversation("m123", "old context");
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("t1", "launch")));
  await shell.send("launch");
  shell.setConversationContext("edited context");
  await shell.approve();
  expect(run("launch")).not.toHaveBeenCalled();
  expect(shell.getPending()).toBeNull();
});

it("validates conversation keys against backend limits", async () => {
  const shell = await load();
  for (const id of ["../settings", "Bad", "x".repeat(27), ""]) {
    await expect(shell.activateConversation(id)).rejects.toThrow(/conversation|mission|invalid/i);
  }
});

it("never executes a malformed tool argument object", async () => {
  const shell = await load();
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", { type: "tool_use", id: "bad", name: "launch", input: [] }))
    .mockResolvedValueOnce(reply("end_turn", text("invalid")));
  await shell.send("launch");
  expect(run("launch")).not.toHaveBeenCalled();
  expect(shell.getPending()).toBeNull();
  expect(sent(1).messages.at(-1)!.content[0]).toMatchObject({ is_error: true });
});

it("does not execute a tool if provider settings change during the request", async () => {
  const shell = await load();
  ai.anthropicMessages.mockImplementationOnce(async () => {
    config.value.models.anthropic = "model-b";
    return reply("tool_use", use("t1", "poke"));
  });
  await shell.send("poke");
  expect(run("poke")).not.toHaveBeenCalled();
  expect(shell.shellState().error).toMatch(/changed/i);
});

it("keeps late hydration confined to the conversation it belongs to", async () => {
  const shell = await load();
  await shell.activateConversation("m123");
  sim.appliers.get("shell-thread")!(JSON.stringify({ messages: [{ role: "user", content: [text("late general")] }], pending: null, jobs: [] }));
  expect(shell.shellState().messages).toEqual([]);
  await shell.activateConversation();
  expect(shell.shellState().messages[0].content[0]).toEqual(text("late general"));
});

it("reports a mission job that finished while another conversation was active", async () => {
  const shell = await load();
  await shell.activateConversation("m123");
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("t1", "launch")))
    .mockResolvedValueOnce(reply("end_turn", text("started")));
  await shell.send("start");
  await shell.approve();
  await shell.activateConversation();
  jobsStore.jobs = [{ id: "j1", label: "Mission", status: "done", output: "finished" }];
  jobsStore.listeners.forEach((l) => l());
  expect(shell.shellState().messages).toEqual([]);
  await shell.activateConversation("m123");
  expect(shell.shellState().messages.at(-1)?.meta?.job).toBe("j1");
  expect(shell.shellState().queued).toEqual([]);
});

it("refuses ambiguous duplicate native tool identifiers before dispatch", async () => {
  const shell = await load();
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("same", "poke"), use("same", "poke")));
  await shell.send("poke");
  expect(run("poke")).not.toHaveBeenCalled();
  expect(shell.shellState().error).toMatch(/identifier|duplicate/i);
});

it("supplies the complete bounded context and refuses oversize context without changing it", async () => {
  const shell = await load();
  const context = "c".repeat(64_000);
  shell.setConversationContext(context);
  expect(() => shell.setConversationContext(`${context}x`)).toThrow(/context|limit|long/i);
  ai.anthropicMessages.mockResolvedValueOnce(reply("end_turn", text("done")));
  await shell.send("context");
  expect((sent(0) as Sent & { system: string }).system).toContain(context);
});

it("exposes an empty truncated provider reply as a retryable error", async () => {
  const shell = await load();
  ai.anthropicMessages.mockResolvedValueOnce(reply("max_tokens", text("")));
  const result = await shell.send("continue");
  expect(result.text).toMatch(/stopped|completing/i);
  expect(shell.shellState().error).toBeTruthy();
});

it("works on a LAN HTTP client where crypto.randomUUID is unavailable", async () => {
  const getRandomValues = crypto.getRandomValues.bind(crypto);
  vi.stubGlobal("crypto", { getRandomValues });
  try {
    const shell = await load();
    await shell.activateConversation("m123");
    expect(shell.shellState().messages).toEqual([]);
  } finally { vi.unstubAllGlobals(); }
});

it("allows a local draft while Acting mode is off without confirming or launching", async () => {
  config.value.actingMode = false;
  const shell = await load();
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("draft1", "draft")))
    .mockResolvedValueOnce(reply("end_turn", text("Draft ready to review.")));
  await shell.send("draft it");
  expect(run("draft")).toHaveBeenCalledOnce();
  expect(run("launch")).not.toHaveBeenCalled();
  expect(shell.getPending()).toBeNull();
  expect(sent(1).messages.at(-1)!.content[0]).toMatchObject({ content: "draft saved" });
});

it("blocks snapshot sends before provider calls or thread writes", async () => {
  backend.snapshot = true;
  const shell = await load();
  const before = localStorage.getItem("cipher-manager.shell-thread");
  const result = await shell.send("start work");
  expect(result.text).toMatch(/snapshot|read.only|desktop/i);
  expect(ai.anthropicMessages).not.toHaveBeenCalled();
  expect(shell.shellState().messages).toEqual([]);
  expect(localStorage.getItem("cipher-manager.shell-thread")).toBe(before);
});

it("blocks an existing approval if the client enters snapshot mode", async () => {
  const shell = await load();
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("t1", "launch")));
  await shell.send("launch");
  backend.snapshot = true;
  const before = localStorage.getItem("cipher-manager.shell-thread");
  const result = await shell.approve();
  expect(result.text).toMatch(/snapshot|read.only|desktop/i);
  expect(run("launch")).not.toHaveBeenCalled();
  expect(ai.anthropicMessages).toHaveBeenCalledOnce();
  expect(localStorage.getItem("cipher-manager.shell-thread")).toBe(before);
});

it("keeps provider failures retryable while blocking retries in snapshot mode", async () => {
  const shell = await load();
  ai.anthropicMessages.mockRejectedValueOnce(new Error("Provider unavailable"));
  await shell.send("work");
  expect(shell.shellState().error).toBe("Provider unavailable");
  backend.snapshot = true;
  const result = await shell.retry();
  expect(result.text).toMatch(/snapshot|read.only|desktop/i);
  expect(ai.anthropicMessages).toHaveBeenCalledOnce();
  expect(shell.shellState().error).toBe("Provider unavailable");
});

it("continues after its own local draft refresh and supplies the new context to the next step", async () => {
  const shell = await load();
  await shell.activateConversation("m123", "Original draft");
  tools.draftRun.mockImplementationOnce(async () => {
    shell.setConversationContext("Assistant's edited draft", "assistant");
    return "draft saved";
  });
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("draft-1", "draft")))
    .mockResolvedValueOnce(reply("end_turn", text("Draft updated. Review it before starting.")));
  const result = await shell.send("Update the checklist");
  expect(result.text).toBe("Draft updated. Review it before starting.");
  expect((sent(1) as Sent & { system: string }).system).toContain("Assistant's edited draft");
  expect(shell.shellState().error).toBeNull();
  expect(run("launch")).not.toHaveBeenCalled();
});

it("still rejects remaining tools when a user edits context during a draft turn", async () => {
  const shell = await load();
  await shell.activateConversation("m123", "Original draft");
  tools.draftRun.mockImplementationOnce(async () => {
    shell.setConversationContext("User's edited draft");
    return "draft saved";
  });
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("draft-1", "draft"), use("poke-1", "poke")));
  await shell.send("Update the checklist");
  expect(run("poke")).not.toHaveBeenCalled();
  expect(shell.shellState().error).toMatch(/context.*changed/i);
  expect(ai.anthropicMessages).toHaveBeenCalledOnce();
});

it("keeps the exact pending arguments through an assistant draft refresh", async () => {
  const shell = await load();
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("launch-1", "launch")))
    .mockResolvedValueOnce(reply("end_turn", text("Started.")));
  await shell.send("Launch it");
  const pending = structuredClone(shell.getPending());
  shell.setConversationContext("Assistant's local proposal", "assistant");
  expect(shell.getPending()).toEqual(pending);
  await shell.approve();
  expect(run("launch")).toHaveBeenCalledOnce();
});

it.each(["interrupted", "running"])("reports a %s job's recovery error as unknown completion without speaking", async (status) => {
  const shell = await load();
  const { speak } = await import("./speech");
  vi.mocked(speak).mockClear();
  ai.anthropicMessages.mockResolvedValueOnce(reply("tool_use", use("launch-1", "launch")))
    .mockResolvedValueOnce(reply("end_turn", text("Started.")));
  await shell.send("Launch it", { voice: true });
  await shell.approve();
  jobsStore.jobs = [{ id: "j1", label: "Thing", status, output: "Partial output", recoveryError: "Connection to original host lost" }];
  jobsStore.listeners.forEach((listener) => listener());
  const report = shell.shellState().messages.at(-1)!;
  expect(shell.textOf(report)).toMatch(/connection lost|interrupted/i);
  expect(shell.textOf(report)).toMatch(/completion unknown/i);
  expect(shell.textOf(report)).not.toMatch(/finished|failed/i);
  expect(speak).not.toHaveBeenCalled();
  expect(shell.shellState().jobs[0]?.id).toBe("j1");
  const count = shell.shellState().messages.length;
  jobsStore.listeners.forEach((listener) => listener());
  expect(shell.shellState().messages).toHaveLength(count);
  jobsStore.jobs = [{ id: "j1", label: "Thing", status: "done", output: "Verified final output" }];
  jobsStore.listeners.forEach((listener) => listener());
  expect(shell.textOf(shell.shellState().messages.at(-1)!)).toMatch(/finished \(done\)/);
  expect(shell.shellState().jobs).toEqual([]);
  expect(speak).toHaveBeenCalledOnce();
});

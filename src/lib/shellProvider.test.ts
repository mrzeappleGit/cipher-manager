import { beforeEach, expect, it, vi } from "vitest";
import type { AppSettings } from "./settings";
import type { ShellMsg } from "./shell";

const transport = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../api", () => ({ aiRequest: transport.request }));
vi.mock("./settings", () => ({ getSettings: () => ({}) }));
vi.mock("./secrets", () => ({
  providerKeyRef: (provider: string) => `{{secret:${provider}-api-key}}`,
  providerKeyConfigured: () => true,
  keyConfigured: () => true,
  keyRef: () => "{{secret:anthropic-api-key}}",
}));

const settings = (provider: AppSettings["provider"]) => ({
  provider, models: { [provider]: "test-model" }, apiKeys: {}, baseUrl: "http://localhost:11434/v1/",
}) as AppSettings;
const tool = { name: "echo", description: "Echo", input_schema: { type: "object" as const, properties: { value: { type: "string" } }, required: ["value"] } };
const messages: ShellMsg[] = [{ role: "user", content: [{ type: "text", text: "check" }] }];
const ok = (data: unknown) => ({ status: 200, text: JSON.stringify(data) });
const body = (index = 0) => JSON.parse(transport.request.mock.calls[index][2]);

beforeEach(() => transport.request.mockReset());

it("pairs OpenAI native calls and tool results and retains provider metadata", async () => {
  const { requestToolTurn } = await import("./shellProvider");
  const rawCall = { id: "c1", type: "function", function: { name: "echo", arguments: '{"value":"hi"}' }, extra_content: { google: { thought_signature: "opaque" } } };
  transport.request.mockResolvedValueOnce(ok({ choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [rawCall] } }] }));
  const turn = await requestToolTurn({ settings: settings("openai"), system: "system", messages, tools: [tool] });
  expect(turn.stop_reason).toBe("tool_use");
  expect(turn.content[0]).toMatchObject({ type: "tool_use", id: "c1", name: "echo", input: { value: "hi" } });
  expect(transport.request.mock.calls[0][0]).toBe("https://api.openai.com/v1/chat/completions");
  expect(transport.request.mock.calls[0][1].Authorization).toBe("Bearer {{secret:openai-api-key}}");
  expect(body().tools).toEqual([{ type: "function", function: { name: "echo", description: "Echo", parameters: tool.input_schema } }]);
  expect(body().max_completion_tokens).toBe(4096);
  transport.request.mockResolvedValueOnce(ok({ choices: [{ finish_reason: "stop", message: { content: "done" } }] }));
  await requestToolTurn({ settings: settings("openai"), system: "system", tools: [tool], messages: [...messages, { role: "assistant", content: turn.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "hi" }, { type: "text", text: "next" }] }] });
  expect(body(1).messages.slice(-3)).toEqual([{ role: "assistant", content: null, tool_calls: [rawCall] }, { role: "tool", tool_call_id: "c1", content: "hi" }, { role: "user", content: "next" }]);
});

it("preserves Gemini signed parts exactly and pairs parallel same-name calls", async () => {
  const { requestToolTurn } = await import("./shellProvider");
  const parts = [
    { text: "private reasoning", thought: true, thoughtSignature: "thought" },
    { functionCall: { id: "a", name: "echo", args: { value: "a" } }, thoughtSignature: "first" },
    { functionCall: { id: "b", name: "echo", args: { value: "b" } } },
  ];
  transport.request.mockResolvedValueOnce(ok({ candidates: [{ finishReason: "STOP", content: { role: "model", parts } }] }));
  const turn = await requestToolTurn({ settings: settings("gemini"), system: "system", messages, tools: [tool] });
  expect(turn.stop_reason).toBe("tool_use");
  expect(turn.content.filter((b) => b.type === "text")).toEqual([]);
  transport.request.mockResolvedValueOnce(ok({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "done", thoughtSignature: "final" }] } }] }));
  await requestToolTurn({ settings: settings("gemini"), system: "system", tools: [tool], messages: [...messages, { role: "assistant", content: turn.content }, { role: "user", content: ["a", "b"].map((id) => ({ type: "tool_result", tool_use_id: id, content: id, is_error: id === "b" })) }] });
  expect(body(1).contents[1]).toEqual({ role: "model", parts });
  expect(body(1).contents[2].parts).toEqual([
    { functionResponse: { id: "a", name: "echo", response: { result: "a" } } },
    { functionResponse: { id: "b", name: "echo", response: { error: "b" } } },
  ]);
  expect(body().systemInstruction).toEqual({ parts: [{ text: "system" }] });
  expect(body().tools[0].functionDeclarations[0].name).toBe("echo");
  expect(transport.request.mock.calls[0][1]["x-goog-api-key"]).toBe("{{secret:gemini-api-key}}");
});

it.each(['{"value":', '[]', 'null', '"plain"'])("marks malformed OpenAI arguments %s as non-executable", async (argumentsText) => {
  const { requestToolTurn } = await import("./shellProvider");
  transport.request.mockResolvedValueOnce(ok({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ id: "bad", type: "function", function: { name: "echo", arguments: argumentsText } }] } }] }));
  const turn = await requestToolTurn({ settings: settings("openai"), system: "s", messages, tools: [tool] });
  expect(turn.content[0].inputError).toMatch(/arguments/i);
});

it("keeps compatible native tools and reports unsupported capability without fallback", async () => {
  const { requestToolTurn } = await import("./shellProvider");
  transport.request.mockResolvedValueOnce({ status: 400, text: JSON.stringify({ error: { message: "model does not support tools" } }) });
  await expect(requestToolTurn({ settings: settings("openai-compatible"), system: "s", messages, tools: [tool] })).rejects.toThrow(/native tool calling/i);
  expect(transport.request).toHaveBeenCalledOnce();
  expect(body().max_tokens).toBe(4096);
});

it("does not treat truncated calls as permission to execute", async () => {
  const { requestToolTurn } = await import("./shellProvider");
  transport.request.mockResolvedValueOnce(ok({ choices: [{ finish_reason: "length", message: { tool_calls: [{ id: "c", type: "function", function: { name: "echo", arguments: "{}" } }] } }] }));
  const turn = await requestToolTurn({ settings: settings("openai"), system: "s", messages, tools: [tool] });
  expect(turn.stop_reason).not.toBe("tool_use");
});

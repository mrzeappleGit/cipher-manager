// Contracts: https://developers.openai.com/api/docs/guides/function-calling
// https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls
// https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures
import { anthropicMessages, providerMessages } from "./ai";
import type { AppSettings } from "./settings";
import type { Block, ShellMsg } from "./shell";

interface ToolDefinition {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}
interface TurnArgs {
  settings: AppSettings;
  system: string;
  tools: ToolDefinition[];
  messages: Array<Pick<ShellMsg, "role" | "content">>;
}
export interface ToolTurn {
  content: Block[];
  stop_reason: "tool_use" | "end_turn" | "pause_turn" | "cutoff";
}
interface NativeBlock extends Block {
  native?: { provider: "gemini" | "openai"; part: Record<string, any> };
}

/** No credentials in persisted approval identity. */
export function providerIdentity(s: AppSettings): string {
  return JSON.stringify([s.provider, s.models?.[s.provider]?.trim() ?? "", s.provider === "openai-compatible" ? s.baseUrl?.trim() ?? "" : ""]);
}

const object = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (blocks: Block[]) => blocks.filter((b) => b.type === "text").map((b) => String(b.text ?? "")).join("\n");
const resultText = (b: Block) => typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? "");

function call(id: unknown, name: unknown, args: unknown, native?: NativeBlock["native"]): Block {
  if (typeof id !== "string" || !id || typeof name !== "string" || !name) throw new Error("Provider returned an invalid tool call identifier or name.");
  let input = args;
  try { if (typeof args === "string" && native?.provider === "openai") input = JSON.parse(args); } catch { input = null; }
  return {
    type: "tool_use", id, name, input: object(input) ? input : {},
    ...(!object(input) ? { inputError: "Tool arguments must be a valid JSON object." } : {}),
    ...(native ? { native } : {}),
  };
}

function anthropicHistory(messages: TurnArgs["messages"]) {
  return messages.map((m) => ({ role: m.role, content: m.content.flatMap((b) => {
    if (b.type === "provider") return [];
    const { native: _native, inputError: _inputError, ...block } = b;
    return [block];
  }) })).filter((m) => m.content.length);
}

function openaiHistory(messages: TurnArgs["messages"]) {
  const out: Array<Record<string, unknown>> = [];
  for (const m of messages) {
    const content = text(m.content);
    if (m.role === "assistant") {
      const calls = m.content.filter((b) => b.type === "tool_use").map((b: NativeBlock) =>
        b.native?.provider === "openai" ? b.native.part : { id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input) } });
      if (content || calls.length) out.push({ role: "assistant", content: content || null, ...(calls.length ? { tool_calls: calls } : {}) });
    } else {
      for (const b of m.content.filter((x) => x.type === "tool_result")) out.push({ role: "tool", tool_call_id: b.tool_use_id, content: resultText(b) });
      if (content) out.push({ role: "user", content });
    }
  }
  return out;
}

function geminiHistory(messages: TurnArgs["messages"]) {
  const calls = new Map<string, NativeBlock>();
  const out: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
  for (const m of messages) {
    const parts = m.content.flatMap((block) => {
      const b = block as NativeBlock;
      if (b.type === "tool_use") calls.set(String(b.id), b);
      // Keep the signature on its original part, including thought and final-text parts.
      if (b.native?.provider === "gemini" && m.role === "assistant") return [b.native.part];
      if (b.type === "text") return [{ text: String(b.text ?? "") }];
      if (b.type === "tool_use") return [{ functionCall: { name: b.name, args: b.input } }];
      if (b.type === "tool_result") {
        const parent = calls.get(String(b.tool_use_id));
        if (!parent) throw new Error("Tool result has no matching call in the conversation.");
        const nativeId = parent.native?.provider === "gemini" ? parent.native.part.functionCall?.id : undefined;
        return [{ functionResponse: { ...(nativeId ? { id: nativeId } : {}), name: parent.name, response: { [b.is_error ? "error" : "result"]: resultText(b) } } }];
      }
      return [];
    });
    if (parts.length) out.push({ role: m.role === "assistant" ? "model" : "user", parts });
  }
  return out;
}

// Anthropic's server web search is provider-specific; client tools share one registry.
const WEB_SEARCH = { type: "web_search_20250305", name: "web_search", max_uses: 5 };
let nextGeminiCall = 0;

export async function requestToolTurn({ settings: s, system, tools, messages }: TurnArgs): Promise<ToolTurn> {
  if (s.provider === "anthropic") {
    const response = await anthropicMessages({ max_tokens: 4096, system, tools: [...tools, WEB_SEARCH], messages: anthropicHistory(messages) }, s);
    if (!Array.isArray(response?.content)) throw new Error("Invalid tool response from Anthropic.");
    return { content: response.content, stop_reason: ["tool_use", "pause_turn", "end_turn"].includes(response.stop_reason) ? response.stop_reason : "cutoff" };
  }
  if (s.provider === "gemini") {
    const response = await providerMessages({
      systemInstruction: { parts: [{ text: system }] }, contents: geminiHistory(messages),
      tools: [{ functionDeclarations: tools.map(({ name, description, input_schema }) => ({ name, description, parameters: input_schema })) }],
      generationConfig: { maxOutputTokens: 4096 },
    }, s);
    const candidate = response?.candidates?.[0];
    if (!Array.isArray(candidate?.content?.parts)) throw new Error(response?.promptFeedback?.blockReason ? `Gemini blocked this request (${response.promptFeedback.blockReason}).` : "Invalid tool response from Gemini.");
    const content: Block[] = candidate.content.parts.map((part: Record<string, any>, i: number) => {
      const native: NativeBlock["native"] = { provider: "gemini", part };
      if (part.functionCall) return call(part.functionCall.id ?? `gemini-${Date.now()}-${++nextGeminiCall}-${i}`, part.functionCall.name, part.functionCall.args ?? {}, native);
      if (typeof part.text === "string" && !part.thought) return { type: "text", text: part.text, native };
      return { type: "provider", native };
    });
    const complete = candidate.finishReason === "STOP";
    return { content, stop_reason: !complete ? "cutoff" : content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn" };
  }
  let response;
  try {
    response = await providerMessages({
      messages: [{ role: "system", content: system }, ...openaiHistory(messages)],
      tools: tools.map(({ name, description, input_schema }) => ({ type: "function", function: { name, description, parameters: input_schema } })),
      [s.provider === "openai" ? "max_completion_tokens" : "max_tokens"]: 4096,
    }, s);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (s.provider === "openai-compatible" && /tool|function.call/i.test(message) && /support|unknown|unrecognized|not allowed|invalid/i.test(message)) {
      throw new Error(`This endpoint/model does not support the shell's native tool calling. Choose a tool-capable model in Settings. ${message}`);
    }
    throw error;
  }
  const choice = response?.choices?.[0];
  if (!object(choice?.message)) throw new Error("Invalid tool response from provider.");
  const content: Block[] = [];
  if (typeof choice.message.content === "string" && choice.message.content) content.push({ type: "text", text: choice.message.content });
  if (choice.message.refusal) throw new Error(String(choice.message.refusal));
  for (const part of choice.message.tool_calls ?? []) {
    if (part.type !== "function") throw new Error("Unsupported native tool call type.");
    content.push(call(part.id, part.function?.name, part.function?.arguments, { provider: "openai", part }));
  }
  return { content, stop_reason: choice.finish_reason === "tool_calls" ? "tool_use" : choice.finish_reason === "stop" ? "end_turn" : "cutoff" };
}

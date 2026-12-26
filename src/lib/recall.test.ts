import { beforeEach, expect, it, vi } from "vitest";
const backend = vi.hoisted(() => ({ semanticSearch: vi.fn(), searchVault: vi.fn() }));
const settings = vi.hoisted(() => ({ vaultDir: "V", notesDir: "", embeddingsUrl: "", embeddingsModel: "", provider: "anthropic", baseUrl: "", apiKeys: {} }));
vi.mock("../api", () => ({ api: backend }));
vi.mock("./ai", () => ({ answerWithContext: vi.fn(), isProviderReady: vi.fn() }));
vi.mock("./settings", () => ({ getSettings: () => settings }));
vi.mock("./secrets", () => ({ providerKeyRef: () => "KEY" }));
import { vaultRecall } from "./recall";

const raw = (name: string) => ({ rel: `${name}.md`, name, snippet: "", score: 1 });
const hit = (name: string, root = "V") => ({ ...raw(name), abs: `${root}\\${name}.md` });
beforeEach(() => {
  backend.semanticSearch.mockReset();
  backend.searchVault.mockReset().mockResolvedValue([raw("keyword")]);
  settings.embeddingsUrl = "http://localhost:11434/v1";
  settings.vaultDir = "V";
  settings.notesDir = "";
});

it("gives the chat provider's key to no other server", async () => {
  backend.semanticSearch.mockResolvedValue([]);
  const sent = async (provider: string, embeddingsUrl: string, baseUrl = "") => {
    Object.assign(settings, { provider, embeddingsUrl, baseUrl });
    await vaultRecall("q", ["q"], 5);
    return backend.semanticSearch.mock.lastCall?.[2];
  };
  expect(await sent("openai", "https://api.openai.com/v1")).toBe("KEY");
  expect(await sent("openai-compatible", "https://ai.example.com/v1", "https://ai.example.com/v1/")).toBe("KEY");
  expect(await sent("openai", "https://api.openai.com.example.com/v1")).toBe("");
  expect(await sent("openai-compatible", "https://vectors.example.com/v1", "https://ai.example.com/v1")).toBe("");
  expect(await sent("anthropic", "https://vectors.example.com/v1")).toBe("");
});

it("uses meaning search when the embeddings endpoint answers", async () => {
  backend.semanticSearch.mockResolvedValue([raw("semantic")]);
  expect(await vaultRecall("why teal", ["teal"], 5)).toEqual({ hits: [hit("semantic")] });
  expect(backend.searchVault).not.toHaveBeenCalled();
});

it("falls back to keyword search and says so when the endpoint is down", async () => {
  backend.semanticSearch.mockRejectedValue(new Error("embeddings request failed: connection refused"));
  const r = await vaultRecall("why teal", ["teal"], 5);
  expect(r.hits).toEqual([hit("keyword")]);
  expect(r.offline).toContain("connection refused");
  expect(backend.searchVault).toHaveBeenCalledWith("V", ["teal"], 5);
});

it("goes straight to keyword search with no endpoint configured", async () => {
  settings.embeddingsUrl = "";
  expect(await vaultRecall("why teal", [], 5)).toEqual({ hits: [hit("keyword")] });
  expect(backend.searchVault).toHaveBeenCalledWith("V", ["why teal"], 5);
  expect(backend.semanticSearch).not.toHaveBeenCalled();
});

it("returns nothing, not an error, when keyword search fails too", async () => {
  backend.semanticSearch.mockRejectedValue(new Error("down"));
  backend.searchVault.mockRejectedValue(new Error("vault folder not found"));
  expect((await vaultRecall("q", ["q"], 5)).hits).toEqual([]);
});

it("searches the wider notes folder when one is set, and says where each hit lives", async () => {
  settings.notesDir = "C:\\Notes\\";
  backend.semanticSearch.mockResolvedValue([raw("idea")]);
  expect((await vaultRecall("q", ["q"], 5)).hits).toEqual([hit("idea", "C:\\Notes")]);
  expect(backend.semanticSearch.mock.calls[0][0]).toBe("C:\\Notes\\");
});

it("returns nothing when no folder is configured", async () => {
  settings.vaultDir = "";
  expect(await vaultRecall("q", ["q"], 5)).toEqual({ hits: [] });
  expect(backend.semanticSearch).not.toHaveBeenCalled();
});

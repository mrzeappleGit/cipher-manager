import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { disableAppInSettings, isUnambiguous, REWRITE_STYLES, saveNibOffsetInSettings, saveScribePreference, useScribeActionState } from "./scribe";
import { getSettings, setSettings } from "./settings";
import type { Issue, ScribeActionState } from "../types";

const bridge = vi.hoisted(() => ({
  callback: null as ((event: { payload: ScribeActionState }) => void) | null,
  getActions: vi.fn(), unlisten: vi.fn(),
}));
vi.mock("../api", () => ({ isTauri: () => true, api: { loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}), scribeGetActionState: bridge.getActions } }));
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(async () => {}),
  listen: vi.fn(async (_event, callback) => { bridge.callback = callback; return bridge.unlisten; }),
}));

const issue = (kind: Issue["kind"], replacements: string[]): Issue => ({
  offset: 0,
  length: 1,
  message: "",
  replacements,
  kind,
  ruleId: "TEST_RULE",
});

describe("saved Scribe preferences", () => {
  it("remembers personal words and ignored rules once and updates only the selected app", () => {
    setSettings({ scribeDictionary: [], scribeIgnoredRules: [], scribeAppLevels: { "code.exe": "grammar" } });
    saveScribePreference({ kind: "dictionary", value: " CipherScribe " });
    saveScribePreference({ kind: "dictionary", value: "cipherscribe" });
    saveScribePreference({ kind: "dictionary", value: "two words" });
    saveScribePreference({ kind: "rule", value: " SPELLING_RULE " });
    saveScribePreference({ kind: "rule", value: "SPELLING_RULE" });
    saveScribePreference({ kind: "level", exe: " NOTEPAD.EXE ", level: "spelling" });
    expect(getSettings()).toMatchObject({ scribeDictionary: ["cipherscribe"], scribeIgnoredRules: ["SPELLING_RULE"], scribeAppLevels: { "code.exe": "grammar", "notepad.exe": "spelling" } });
    saveScribePreference({ kind: "level", exe: "NOTEPAD.EXE", level: null });
    expect(getSettings().scribeAppLevels).toEqual({ "code.exe": "grammar" });
  });
});

it("does not let the initial action query replace a newer preview event", async () => {
  let resolveInitial!: (state: ScribeActionState) => void;
  bridge.getActions.mockImplementationOnce(() => new Promise<ScribeActionState>((resolve) => { resolveInitial = resolve; }));
  const { result, unmount } = renderHook(useScribeActionState);
  await waitFor(() => expect(bridge.getActions).toHaveBeenCalled());
  const current = { preview: { id: 9, exe: "notepad.exe", original: "hello", rewritten: "Hello.", style: "formal" }, canUndo: true, error: null };
  act(() => bridge.callback!({ payload: current }));
  await act(async () => resolveInitial({ preview: null, canUndo: false, error: null }));
  expect(result.current).toEqual(current);
  unmount();
  expect(bridge.unlisten).toHaveBeenCalledOnce();
});

describe("isUnambiguous", () => {
  it("a spelling issue with replacements is unambiguous", () => {
    expect(isUnambiguous(issue("spelling", ["teh"]))).toBe(true);
  });

  it("a style issue with replacements is not unambiguous", () => {
    expect(isUnambiguous(issue("style", ["concise"]))).toBe(false);
  });

  it("a grammar issue with no replacements is not unambiguous", () => {
    expect(isUnambiguous(issue("grammar", []))).toBe(false);
  });

  // Rust's rule is a blacklist (kind != "style"), and the likeliest drift is a
  // whitelist (kind === "spelling"), which every case above still passes.
  it("a grammar issue with replacements is unambiguous", () => {
    expect(isUnambiguous(issue("grammar", ["their"]))).toBe(true);
  });
});

describe("REWRITE_STYLES", () => {
  // Rust has its own copy in scribe/mod.rs and REJECTS anything outside it, so
  // a value added on one side only makes the panel's chip fail at the command
  // boundary. Keep this list in lockstep with that one.
  it("matches the wire values Rust accepts", () => {
    expect(REWRITE_STYLES.map((s) => s.value)).toEqual([
      "formal",
      "casual",
      "concise",
      "expand",
      "leet",
      "prompt",
    ]);
  });

  // Dropped by the fold-in and put back: the standalone app and the extension
  // both shipped it, and the proxy answers to it.
  it("offers the prompt-improver the standalone app had", () => {
    expect(REWRITE_STYLES.find((s) => s.value === "prompt")?.label).toBe("Improve prompt");
  });

  it("never sends a display label as a wire value", () => {
    // "L33t" is the label; "leet" is what the endpoint takes.
    for (const s of REWRITE_STYLES) expect(s.value).toBe(s.value.toLowerCase());
    expect(REWRITE_STYLES.find((s) => s.label === "L33t")?.value).toBe("leet");
  });
});

describe("disableAppInSettings", () => {
  it("appends a new exe to the disabled list", () => {
    setSettings({ scribeDisabledApps: [] });
    disableAppInSettings("notepad.exe");
    expect(getSettings().scribeDisabledApps).toEqual(["notepad.exe"]);
  });

  it("does not duplicate an exe already on the list", () => {
    setSettings({ scribeDisabledApps: ["notepad.exe"] });
    disableAppInSettings("notepad.exe");
    expect(getSettings().scribeDisabledApps).toEqual(["notepad.exe"]);
  });
});

describe("saveNibOffsetInSettings", () => {
  it("remembers an app position without replacing another app's position", () => {
    setSettings({ scribeNibOffsets: { "code.exe": { x: 8, y: -20 } } });
    saveNibOffsetInSettings({ exe: " NOTEPAD.EXE ", offset: { x: -10, y: 30 } });
    expect(getSettings().scribeNibOffsets).toEqual({
      "code.exe": { x: 8, y: -20 }, "notepad.exe": { x: -10, y: 30 },
    });
  });

  it("resets just the selected app", () => {
    setSettings({ scribeNibOffsets: {
      "code.exe": { x: 8, y: -20 }, "notepad.exe": { x: -10, y: 30 },
    } });
    saveNibOffsetInSettings({ exe: "NOTEPAD.EXE", offset: null });
    saveNibOffsetInSettings({ exe: "missing.exe", offset: null });
    expect(getSettings().scribeNibOffsets).toEqual({ "code.exe": { x: 8, y: -20 } });
  });

  it("ignores invalid movement payloads", () => {
    setSettings({ scribeNibOffsets: { "code.exe": { x: 8, y: -20 } } });
    for (const offset of [{ x: NaN, y: 0 }, { x: 0, y: Infinity }, { x: 100001, y: 0 }]) {
      saveNibOffsetInSettings({ exe: "code.exe", offset });
    }
    saveNibOffsetInSettings({ exe: " ", offset: { x: 1, y: 1 } });
    expect(getSettings().scribeNibOffsets).toEqual({ "code.exe": { x: 8, y: -20 } });
  });
});

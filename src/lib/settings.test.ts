import { describe, expect, it, vi } from "vitest";
import { getSettings, setSettings, toggleScribeDisabledApp } from "./settings";

const backend = vi.hoisted(() => ({ loadAppState: vi.fn(async () => null as string | null), saveAppState: vi.fn(async (_key: string, _value: string) => {}) }));
vi.mock("../api", () => ({ api: backend }));

describe("scribe settings", () => {
  it("defaults the live loop and hotkeys to off", () => {
    // Opt-in: this installs a keyboard hook and claims two global shortcuts.
    expect(getSettings().scribeNib).toBe(false);
    expect(getSettings().scribeHotkeys).toBe(false);
    expect(getSettings().scribeEndpoint).toBe("");
  });

  it("defaults the rewrite style to formal", () => {
    expect(getSettings().scribeRewriteStyle).toBe("formal");
  });

  it("starts with no remembered nib positions", () => {
    expect(getSettings().scribeNibOffsets).toEqual({});
  });

  it("round-trips the per-app kill list", () => {
    setSettings({ scribeDisabledApps: ["notepad.exe"] });
    expect(getSettings().scribeDisabledApps).toEqual(["notepad.exe"]);
  });

  it("toggleScribeDisabledApp adds then removes an exe", () => {
    setSettings({ scribeDisabledApps: [] });
    toggleScribeDisabledApp("code.exe");
    expect(getSettings().scribeDisabledApps).toEqual(["code.exe"]);
    toggleScribeDisabledApp("code.exe");
    expect(getSettings().scribeDisabledApps).toEqual([]);
  });

  it("toggleScribeDisabledApp removes an existing entry case-insensitively", () => {
    setSettings({ scribeDisabledApps: ["code.exe"] });
    toggleScribeDisabledApp("CODE.EXE");
    expect(getSettings().scribeDisabledApps).toEqual([]);
  });
});

describe("remembered nib position hydration", () => {
  it.each(["local", "disk"])("normalizes malformed offsets from %s", async (source) => {
    vi.resetModules();
    localStorage.clear();
    const raw = JSON.stringify({ scribeNibOffsets: {
      " NOTEPAD.EXE ": { x: -100000, y: 100000 },
      "code.exe": { x: 10, y: -20 },
      "CODE.EXE": { x: 30, y: 40 },
      "": { x: 1, y: 2 },
      "broken.exe": { x: "1", y: 2 },
      "outside.exe": { x: 100001, y: 2 },
      "null.exe": null,
      "array.exe": [1, 2],
    } });
    if (source === "local") localStorage.setItem("cipher-manager.settings", raw);
    backend.loadAppState.mockResolvedValueOnce(source === "disk" ? raw : null);
    const settings = await import("./settings");
    await settings.settingsReady;
    expect(settings.getSettings().scribeNibOffsets).toEqual({
      "notepad.exe": { x: -100000, y: 100000 }, "code.exe": { x: 30, y: 40 },
    });
    localStorage.clear();
  });

  it.each([[null], [[]], ["broken"], [42]])("discards a malformed offset map %j", async (scribeNibOffsets) => {
    vi.resetModules();
    localStorage.clear();
    backend.loadAppState.mockResolvedValueOnce(JSON.stringify({ scribeNibOffsets }));
    const settings = await import("./settings");
    await settings.settingsReady;
    expect(settings.getSettings().scribeNibOffsets).toEqual({});
    localStorage.clear();
  });
});

describe("Scribe preferences", () => {
  it.each(["local", "disk"])("validates saved words, rules, quiet mode and per-app levels from %s", async (source) => {
    vi.resetModules();
    localStorage.clear();
    const raw = JSON.stringify({
      scribeDictionary: [" CipherScribe ", "cipherscribe", "Zorbly", "two words", "", 7],
      scribeIgnoredRules: [" RULE_ONE ", "RULE_ONE", "RULE_TWO", "", false],
      scribeQuietMode: "true",
      scribeAppLevels: { " NOTEPAD.EXE ": "spelling", "code.exe": "grammar", "CHAT.EXE": "grammar", "chat.exe": "all", "broken.exe": "off", " ": "all" },
    });
    if (source === "local") localStorage.setItem("cipher-manager.settings", raw);
    backend.loadAppState.mockResolvedValueOnce(source === "disk" ? raw : null);
    const settings = await import("./settings");
    await settings.settingsReady;
    expect(settings.getSettings()).toMatchObject({
      scribeDictionary: ["cipherscribe", "zorbly"],
      scribeIgnoredRules: ["RULE_ONE", "RULE_TWO"],
      scribeQuietMode: false,
      scribeAppLevels: { "notepad.exe": "spelling", "code.exe": "grammar" },
    });
    expect(settings.getSettings().scribeAppLevels).toEqual({ "notepad.exe": "spelling", "code.exe": "grammar" });
    settings.setSettings({ scribeQuietMode: true });
    await settings.flushSettings();
    expect(JSON.parse(localStorage.getItem("cipher-manager.settings")!)).toMatchObject({ scribeQuietMode: true, scribeDictionary: ["cipherscribe", "zorbly"] });
    expect(JSON.parse(backend.saveAppState.mock.calls.at(-1)![1])).toMatchObject({ scribeQuietMode: true, scribeAppLevels: { "notepad.exe": "spelling", "code.exe": "grammar" } });
    localStorage.clear();
  });
});

describe("publishing settings", () => {
  it("requires an explicit destination and opt-in", () => {
    expect(getSettings().sshHost).toBe("");
    expect(getSettings().scheduleRemotePath).toBe("");
    expect(getSettings().snapshotRemotePath).toBe("");
    expect(getSettings().cloudSyncEnabled).toBe(false);
  });

  it("retains explicit publishing and Scribe configuration", () => {
    const configured = {
      sshHost: "user@publish.example.com",
      scheduleRemotePath: "/srv/site/schedule.json",
      snapshotRemotePath: "/srv/private/index.html",
      scribeEndpoint: "https://scribe.example.com",
    };
    setSettings(configured);
    expect(getSettings()).toMatchObject(configured);
    setSettings({ sshHost: "", scheduleRemotePath: "", snapshotRemotePath: "", scribeEndpoint: "" });
  });
});

import { afterEach, expect, it, vi } from "vitest";
import appSource from "../App.tsx?raw";

const openInMain = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../api", () => ({ api: { openInMain } }));
vi.mock("./settings", () => ({ getSettings: () => ({}) }));
vi.mock("./recall", () => ({ notesRoot: () => "" }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each(["browser", "desktop", "snapshot"])("lists every available standalone %s screen once", async mode => {
  if (mode !== "browser") vi.stubGlobal("__TAURI_INTERNALS__", {});
  if (mode === "snapshot") vi.stubGlobal("__CIPHER_SNAPSHOT__", {});
  const { SCREENS, findScreens } = await import("./navigation");
  const standalone = [...appSource.matchAll(/<Route\s+path="(\/[^"]*)"/g)]
    .map(m => m[1].replace(/\/:\w+\?$/, ""))
    .filter(path => !path.includes(":"));
  const desktopOnly = ["/map", "/goals", "/chat/work", "/patchrook"];
  expect(SCREENS.map(s => s.to).sort()).toEqual(
    standalone.filter(path => mode === "desktop" || !desktopOnly.includes(path)).sort()
  );
  for (const screen of SCREENS) expect(findScreens(screen.label)[0]).toBe(screen);
  expect(findScreens("")[0].label).toBe("Today");
  expect(findScreens("overview")[0].to).toBe("/");
  expect(findScreens("  NoTeS ")[0].to).toBe("/documents");
  expect(findScreens("calendar tasks")[0].to).toBe("/deck");
  expect(findScreens("terminal")[0].to).toBe("/agents");
  expect(findScreens("blockers")[0]?.to).toBe(mode === "desktop" ? "/chat/work" : undefined);
  expect(findScreens("work map")[0]?.to).toBe(mode === "desktop" ? "/map" : undefined);
  expect(findScreens("approvals")[0]?.to).toBe(mode === "desktop" ? "/goals" : undefined);
  expect(findScreens("PR reviews")[0]?.to).toBe(mode === "desktop" ? "/patchrook" : undefined);
  if (mode === "desktop") {
    const projects = SCREENS.findIndex(screen => screen.to === "/projects");
    expect(SCREENS[projects + 1]).toMatchObject({ to: "/patchrook", label: "Patchrook" });
  }

  const { matchActions } = await import("./universal");
  for (const screen of SCREENS) {
    expect(matchActions(screen.label).map(a => a.name)).toContain(screen.label);
  }
  const work = matchActions("blockers").find(a => a.name === "Ask about my work");
  if (mode === "desktop") {
    await work?.run?.();
    expect(openInMain).toHaveBeenCalledWith("/chat/work");
  } else {
    expect(work).toBeUndefined();
  }
});

import { afterEach, expect, it, vi } from "vitest";
import { initTheme, setDarkMode } from "./theme";

const key = "cipher-manager.theme";
const theme = () => document.documentElement.dataset.theme;
let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  vi.restoreAllMocks();
  localStorage.removeItem(key);
  delete document.documentElement.dataset.theme;
});

it("starts on ivory paper and restores a local choice before the app mounts", () => {
  stop = initTheme();
  expect(theme()).toBe("light");
  expect(localStorage.getItem(key)).toBeNull();
  setDarkMode(true);
  expect(localStorage.getItem(key)).toBe("dark");
  stop();
  delete document.documentElement.dataset.theme;
  stop = initTheme();
  expect(theme()).toBe("dark");
  setDarkMode(false);
  expect(localStorage.getItem(key)).toBe("light");
});

it("updates other windows when the preference changes or storage is cleared", () => {
  localStorage.setItem(key, "unknown");
  stop = initTheme();
  expect(theme()).toBe("light");
  const change = (key: string | null, newValue: string | null) =>
    window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
  change(key, "dark");
  expect(theme()).toBe("dark");
  change("unrelated", "light");
  expect(theme()).toBe("dark");
  change(null, null);
  expect(theme()).toBe("light");
  stop();
  change(key, "dark");
  expect(theme()).toBe("light");
});

it("still switches the current window when storage is blocked", () => {
  const blocked = () => { throw new Error("Storage disabled"); };
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
  stop = initTheme();
  expect(theme()).toBe("light");
  setDarkMode(true);
  expect(theme()).toBe("dark");
});

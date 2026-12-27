import { useSyncExternalStore } from "react";

// Appearance belongs to this device. Keep it out of the workspace settings mirrored to the phone.
const key = "cipher-manager.theme";
const listeners = new Set<() => void>();
const isDark = () => document.documentElement.dataset.theme === "dark";

function apply(dark: boolean) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  for (const listener of listeners) listener();
}

/** Run before mounting React, including in the standalone search and Scribe windows. */
export function initTheme() {
  try {
    apply(localStorage.getItem(key) === "dark");
  } catch {
    apply(false);
  }
  const sync = (event: StorageEvent) => {
    if (event.key === key || event.key === null) apply(event.newValue === "dark");
  };
  window.addEventListener("storage", sync);
  return () => window.removeEventListener("storage", sync);
}

export function setDarkMode(dark: boolean) {
  apply(dark);
  try {
    localStorage.setItem(key, dark ? "dark" : "light");
  } catch {
    // Storage can be unavailable for a saved copy. The switch still works in this window.
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useDarkMode = () => useSyncExternalStore(subscribe, isDark);

// How many notes Knowledge has read, for the figure beside its name in the frame. Nothing reads the vault only to count it.

import { useSyncExternalStore } from "react";

let count: number | undefined;
const listeners = new Set<() => void>();

export function setNoteCount(n: number | undefined) {
  count = n;
  listeners.forEach((l) => l());
}

export const useNoteCount = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => count);

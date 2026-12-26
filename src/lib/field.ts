// Whether the dialog behind the one field, "Ask Cipher or jump to anything", is open (components/FieldDialog.tsx).

import { useSyncExternalStore } from "react";

let open = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (next === open) return;
  open = next;
  for (const l of listeners) l();
}
export const openField = () => set(true);
export const closeField = () => set(false);
export const toggleField = () => set(!open);

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useFieldOpen = () => useSyncExternalStore(subscribe, () => open);

/** Three words or a question mark: that is asked, not looked up. */
export const isQuestion = (text: string) => /\?\s*$/.test(text) || text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length > 2;

/** These pages are the conversation already. */
export const hasOwnConversation = (pathname: string) => pathname === "/chat" || pathname.startsWith("/missions/");

// Where a page stands in the frame (components/Layout.tsx), and the size of the window both are drawn for.

import { createContext, useContext, useSyncExternalStore } from "react";

export interface Frame {
  /** Where a page with a city hangs it: between the head and the signs. null while it is not there yet. */
  hero: HTMLElement | null;
  /** The names of the place's pages stand above this page, and one of them is its title. */
  named: boolean;
  /** Where such a page puts its buttons: at the right of the names. null while that is not there yet, undefined on a phone, which has no room for them there. */
  acts: HTMLElement | null | undefined;
}
/** undefined where there is no frame, as in tests: then a page draws everything in its own place. */
export const FrameContext = createContext<Frame | undefined>(undefined);
export const useFrame = () => useContext(FrameContext);

export interface Size { width: number; height: number }
const read = (): Size => ({ width: innerWidth, height: innerHeight });
let size = read();
const measure = (changed: () => void) => {
  const now = read();
  if (now.width === size.width && now.height === size.height) return;
  size = now;
  changed();
};
/** The window, scrollbar included. */
export function useWindowSize(): Size {
  return useSyncExternalStore((changed) => {
    const onResize = () => measure(changed);
    addEventListener("resize", onResize);
    onResize(); // it can have changed while nobody was listening
    return () => removeEventListener("resize", onResize);
  }, () => size);
}

/** The same line as --breakpoint-md in index.css. */
export const isPhone = ({ width }: Size) => width < 820;
/** The scale of a city. It is drawn for a window of 1440 by 900. */
export const cityScale = ({ width, height }: Size) => Math.max(0.6, Math.min((height - 260) / 640, width / 1200, 1.2));
/** The space left and right of everything in the frame: --m in frame.css. */
export const marginOf = ({ width }: Size) => (width < 820 ? 20 : width < 1180 ? 24 : Math.max(48, (width - 1760) / 2));
/** Where the rail of the thin track lies: --rail in frame.css. */
export const railOf = ({ height }: Size) => (height < 720 ? 66 : 82);
/** How high a city page's picture is, down to the rail its signs hang from. */
export const heroHeight = (k: number) => Math.round(484 * k) + 60;

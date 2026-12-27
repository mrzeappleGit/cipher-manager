import { useSyncExternalStore } from "react";

export interface Size { width: number; height: number }
const read = (): Size => ({ width: innerWidth, height: innerHeight });
let size = read();
const snapshot = () => {
  if (innerWidth !== size.width || innerHeight !== size.height) size = read();
  return size;
};
const subscribe = (changed: () => void) => {
  // Notify every subscriber. React compares the shared snapshot for each of them.
  addEventListener("resize", changed);
  return () => removeEventListener("resize", changed);
};
/** The window, scrollbar included. */
export function useWindowSize(): Size {
  return useSyncExternalStore(subscribe, snapshot);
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

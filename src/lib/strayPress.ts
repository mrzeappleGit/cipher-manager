const CONTROL = "a, button, input, label, select, textarea, summary, [role=button], [role=option]";

/** Which control was pressed and what it said. A label stands for its field. */
function pressed(target: EventTarget | null) {
  const found = target instanceof Element ? target.closest(CONTROL) : null;
  const el = found instanceof HTMLLabelElement ? found.control ?? found : found;
  return { el, name: el && (el.getAttribute("aria-label") ?? el.textContent) };
}

/**
 * A press can change the page, and then the second half of a double click lands on what has slid under the
 * pointer: the next row's "Approve", or the same button that says "Start" by now. Such a press doesn't count,
 * and neither does an Enter that is only held down.
 */
export function ignoreStrayPresses() {
  let last: (ReturnType<typeof pressed> & { at: number; x: number; y: number }) | undefined;
  let stray = false; // carries from the mouse button going down to its click
  const moved = (e: MouseEvent) => {
    if (!last || e.timeStamp - last.at > 400 || Math.abs(e.clientX - last.x) > 8 || Math.abs(e.clientY - last.y) > 8) return false;
    const now = pressed(e.target);
    return now.el !== last.el || now.name !== last.name;
  };
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };
  addEventListener("mousedown", (e) => {
    stray = moved(e);
    if (stray) stop(e);
  }, true);
  addEventListener("click", (e) => {
    if (!e.detail) return; // by keyboard or by script
    if (stray || moved(e)) stop(e);
    else last = { ...pressed(e.target), at: e.timeStamp, x: e.clientX, y: e.clientY };
  }, true);
  addEventListener("keydown", (e) => {
    const typing = e.target instanceof HTMLElement && (e.target.tagName === "TEXTAREA" || e.target.isContentEditable);
    if (e.repeat && e.key === "Enter" && !typing) stop(e);
  }, true);
}

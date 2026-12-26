import { afterEach, expect, it, vi } from "vitest";
import { ignoreStrayPresses } from "./strayPress";

ignoreStrayPresses();
afterEach(() => { document.body.innerHTML = ""; });

let clock = 10_000;
/** One press of the mouse on whatever is there now, `after` milliseconds after the one before. */
function press(target: Element, after = 1000, x = 50) {
  clock += after;
  for (const type of ["mousedown", "click"]) {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: 50 });
    Object.defineProperty(e, "timeStamp", { value: clock });
    target.dispatchEvent(e);
  }
}
function add<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, onClick = vi.fn()) {
  const el = document.createElement(tag);
  el.textContent = text;
  el.addEventListener("click", onClick);
  document.body.append(el);
  return { el, onClick };
}

it("drops the second press of a double click when another control has slid under the pointer", () => {
  const first = add("button", "Approve"), next = add("button", "Approve");
  press(first.el);
  press(next.el, 180);
  expect(first.onClick).toHaveBeenCalledTimes(1);
  expect(next.onClick).not.toHaveBeenCalled();
  press(next.el, 250); // 430 ms after the first press: meant
  expect(next.onClick).toHaveBeenCalledTimes(1);
});

it("drops it when the same button says something else by now", () => {
  const { el, onClick } = add("button", "Reopen mission");
  press(el);
  el.textContent = "Start mission";
  press(el, 200);
  expect(onClick).toHaveBeenCalledTimes(1);
});

it("lets quick presses on one control and presses somewhere else through", () => {
  const plus = add("button", "+"), other = add("button", "Other");
  press(plus.el);
  press(plus.el, 100);
  press(other.el, 100, 90);
  expect(plus.onClick).toHaveBeenCalledTimes(2);
  expect(other.onClick).toHaveBeenCalledTimes(1);
});

it("still ticks a box by its label", () => {
  const { el } = add("label", "Send the invoice");
  const box = document.createElement("input");
  box.type = "checkbox";
  el.append(box);
  press(el);
  expect(box.checked).toBe(true);
});

it("ignores a held Enter except where a new line is typed", () => {
  const onKey = vi.fn();
  for (const tag of ["button", "input", "textarea"] as const) {
    const { el } = add(tag, "");
    el.addEventListener("keydown", () => onKey(tag));
    for (const repeat of [false, true]) el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat, bubbles: true, cancelable: true }));
  }
  expect(onKey.mock.calls.flat()).toEqual(["button", "input", "textarea", "textarea"]);
});

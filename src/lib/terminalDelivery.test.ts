import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TerminalDelivery } from "./terminalDelivery";

function setup() {
  const writes: { text: string; signal: AbortSignal; ok: () => void; fail: () => void }[] = [];
  const delivery = new TerminalDelivery((text, signal) => new Promise<void>((resolve, reject) => {
    writes.push({ text, signal, ok: resolve, fail: () => reject(new Error("secret transport detail")) });
  }));
  delivery.setEnabled(true);
  return { delivery, writes };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const settle = () => vi.advanceTimersByTimeAsync(0);

it("serializes key, paste and line writes, clearing only an acknowledged draft", async () => {
  const { delivery: d, writes } = setup();
  d.keys("a");
  d.keys("b");
  d.edit("  coffee  ");
  d.submit();
  d.submit();
  d.edit("no");
  d.keys("\r");
  expect(d.snapshot()).toEqual({ line: "  coffee  ", pending: true, paused: null });
  expect(writes.map(w => w.text)).toEqual(["a"]);
  writes[0].ok();
  await settle();
  expect(writes[1].text).toBe("b");
  writes[1].ok();
  await settle();
  expect(writes[2].text).toBe("  coffee  \r");
  expect(d.snapshot().line).toBe("  coffee  ");
  writes[2].ok();
  await settle();
  expect(writes).toHaveLength(3);
  expect(d.snapshot()).toEqual({ line: "", pending: false, paused: null });
});

it("stops on a rejected keystroke, drops the rest including Enter and does not resume on reconnect", async () => {
  const { delivery: d, writes } = setup();
  d.keys("a");
  d.keys("z");
  d.keys("\r");
  d.edit("keep");
  d.submit();
  writes[0].fail();
  await settle();
  expect(d.snapshot()).toEqual({ line: "keep", pending: false, paused: "keys" });
  d.setEnabled(false);
  d.setEnabled(true);
  d.keys("x");
  d.submit();
  d.retry();
  await vi.advanceTimersByTimeAsync(60000);
  expect(writes).toHaveLength(1);
  d.resume();
  expect(d.snapshot().line).toBe("keep");
  expect(writes).toHaveLength(1);
  d.keys("n");
  expect(writes[1].text).toBe("n");
});

it("requires manual retry and uses the edited line exactly once", async () => {
  const { delivery: d, writes } = setup();
  d.edit("one");
  d.submit();
  writes[0].fail();
  await settle();
  expect(d.snapshot()).toEqual({ line: "one", pending: false, paused: "line" });
  d.edit("two");
  d.submit();
  d.keys("\r");
  expect(writes).toHaveLength(1);
  d.retry();
  d.retry();
  expect(writes.map(w => w.text)).toEqual(["one\r", "two\r"]);
  writes[1].ok();
  await settle();
  expect(d.snapshot()).toEqual({ line: "", pending: false, paused: null });
});

it("aborts stalled writes and ignores a late success during a newer attempt", async () => {
  const { delivery: d, writes } = setup();
  d.edit("one");
  d.submit();
  await vi.advanceTimersByTimeAsync(15000);
  expect(writes[0].signal.aborted).toBe(true);
  expect(d.snapshot().paused).toBe("line");
  d.edit("updated");
  d.retry();
  writes[0].ok();
  await settle();
  expect(d.snapshot()).toEqual({ line: "updated", pending: true, paused: null });
  writes[1].fail();
  await settle();
  d.resume();
  expect(d.snapshot()).toEqual({ line: "updated", pending: false, paused: null });
  expect(writes).toHaveLength(2);
});

it("interrupts delivery on detach, blocks edits and sends while disabled and never replays", async () => {
  const { delivery: d, writes } = setup();
  d.edit("kept");
  d.submit();
  d.setEnabled(false);
  writes[0].ok();
  await settle();
  expect(writes[0].signal.aborted).toBe(true);
  d.edit("lost");
  d.resume();
  d.retry();
  d.submit();
  d.keys("x");
  expect(d.snapshot()).toEqual({ line: "kept", pending: false, paused: "line" });
  d.setEnabled(true);
  expect(writes).toHaveLength(1);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash, createPublicKey } from "node:crypto";
import { eligibleDomain, confirmDomain, validDomain } from "./filter.js";

const allowed = ["https://edit.example/*", "https://other.example/*"];
const tab = { id: 1, windowId: 2, active: true, incognito: false, status: "complete",
  url: "https://edit.example/private?q=secret#fragment",
  get title() { throw new Error("read title"); } };

test("only opted-in, focused, ordinary HTTPS tabs yield a domain", () => {
  const privateTab = { active: true, url: tab.url, incognito: true, status: "complete" };
  assert.equal(eligibleDomain(privateTab, allowed), null);
  assert.equal(eligibleDomain(tab, allowed), "edit.example");
  assert.equal(eligibleDomain(tab, ["https://*.example/*"]), null);
  for (const patch of [{ active: false }, { status: "loading" }, { pendingUrl: "https://other.example" },
    { incognito: undefined }, { url: undefined }, { url: "http://edit.example/" },
    { url: "https://evil.edit.example/" }, { url: "https://edit.example:8443/" },
    { url: "https://user:pass@edit.example/" }, { url: "https://edit.example@evil.example/" }])
    assert.equal(eligibleDomain(Object.assign(Object.create(tab), patch), allowed), null);
  for (const bad of ["127.0.0.1", "edit.example.", "*", ".example", "a..example", "-a.example", "edit.example?q", "https://edit.example"])
    assert.equal(validDomain(bad), false);
});

test("only the bundled extension can use the host, with no automatic site access", () => {
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", import.meta.url)));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.incognito, "not_allowed");
  assert.deepEqual(manifest.permissions, ["nativeMessaging"]);
  assert.deepEqual(manifest.optional_host_permissions, ["https://*/*"]);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  const key = Buffer.from(manifest.key, "base64");
  createPublicKey({ key, type: "spki", format: "der" });
  const id = createHash("sha256").update(key).digest("hex").slice(0, 32)
    .replace(/./g, c => String.fromCharCode(97 + parseInt(c, 16)));
  const wire = readFileSync(new URL("../../src-tauri/src/continuity/browser_wire.rs", import.meta.url), "utf8");
  assert.ok(wire.includes("chrome-extension://" + id + "/"));
});

test("a redirected, replaced or permission-revoked tab never sends a hint", async () => {
  const read = (after, grants = allowed) => confirmDomain(async () => tab, async () => grants, async () => after);
  assert.equal(await read(tab), "edit.example");
  for (const patch of [{ url: "https://other.example/" }, { id: 3 }, { windowId: 3 }, { incognito: true }])
    assert.equal(await read(Object.assign(Object.create(tab), patch)), null);
  assert.equal(await read(null), null);
  assert.equal(await read(tab, []), null);
});

test("worker waits for the desktop and never retries or sends on a stale port", async t => {
  const event = () => ({ addListener(fn) { this.fire = fn; } });
  const activated = event(), revoked = event();
  let port, reads = 0, current = tab, focused = true;
  const sent = [];
  const clock = 1_800_000_000_000;
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: clock });
  globalThis.chrome = {
    permissions: { getAll: async () => ({ origins: allowed }), onRemoved: revoked },
    windows: { onFocusChanged: event(), getLastFocused: async () => ({ focused, id: 2, incognito: false, type: "normal" }) },
    tabs: { onActivated: activated, onUpdated: event(), query: async query => {
      assert.deepEqual(query, { active: true, windowId: 2, lastFocusedWindow: true });
      reads++;
      return [current];
    } },
    runtime: { connectNative: name => {
      assert.equal(name, "com.cipher.continuity");
      return port = { onMessage: event(), onDisconnect: event(),
        postMessage: message => sent.push(message), disconnect() { this.onDisconnect.fire(); } };
    } },
  };
  t.after(() => { delete globalThis.chrome; });
  await import("./worker.js");
  async function connect() {
    activated.fire();
    t.mock.timers.tick(3500);
    await new Promise(resolve => setImmediate(resolve));
  }
  await connect();
  assert.equal(reads, 0);
  port.disconnect();
  await port.onMessage.fire(true);
  assert.equal(reads, 0);
  await connect();
  focused = false;
  await port.onMessage.fire(true);
  assert.equal(reads, 0);
  focused = true;
  await connect();
  current = Object.assign(Object.create(tab), { incognito: true });
  await port.onMessage.fire(true);
  current = tab;
  await connect();
  revoked.fire();
  await port.onMessage.fire(true);
  assert.deepEqual(sent, []);
  await connect();
  await port.onMessage.fire(true);
  assert.deepEqual(sent, [{ domain: "edit.example", at: clock + 14000 }]);

  await t.test("redirect during the activation delay cannot sample another approved site", async () => {
    sent.length = 0;
    activated.fire();
    t.mock.timers.tick(1000);
    chrome.tabs.onUpdated.fire(tab.id, { status: "loading" }, tab);
    current = Object.assign(Object.create(tab), { url: "https://other.example/redirect" });
    chrome.tabs.onUpdated.fire(tab.id, { status: "complete" }, current);
    t.mock.timers.tick(3500);
    await new Promise(resolve => setImmediate(resolve));
    await port.onMessage.fire(true);
    assert.deepEqual(sent, []);

    const at = Date.now();
    await connect();
    await port.onMessage.fire(true);
    assert.deepEqual(sent, [{ domain: "other.example", at }]);
  });
});

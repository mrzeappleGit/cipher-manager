import { confirmDomain } from "./filter.js";

async function active() {
  const window = await chrome.windows.getLastFocused();
  if (!window.focused || window.incognito !== false || window.type !== "normal") return null;
  const [tab] = await chrome.tabs.query({ active: true, windowId: window.id, lastFocusedWindow: true });
  return tab;
}
const permissions = async () => (await chrome.permissions.getAll()).origins ?? [];

let timer, port, generation = 0;
// A navigation, focus change or revocation cancels the outstanding request.
// Do not even query a tab until a running desktop requests a fresh sample.
function cancel() {
  generation++;
  clearTimeout(timer);
  port?.disconnect();
  port = undefined;
}

function changed() {
  cancel();
  const revision = generation;
  const at = Date.now();
  timer = setTimeout(async () => {
    if (!(await permissions()).length || revision !== generation) return;
    const channel = chrome.runtime.connectNative("com.cipher.continuity");
    port = channel;
    channel.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port === channel) port = undefined;
    });
    channel.onMessage.addListener(async ready => {
      if (ready !== true || channel !== port) return;
      try {
        const domain = await confirmDomain(active, permissions);
        if (domain && channel === port && Date.now() - at < 10000) channel.postMessage({ domain, at });
        else channel.disconnect();
      } catch { channel.disconnect(); }
    });
    setTimeout(() => channel.disconnect(), 6000);
  }, 3500);
}
chrome.tabs.onActivated.addListener(changed);
chrome.tabs.onUpdated.addListener((_, change, tab) => {
  // A redirect can finish before the first domain check. Only a fresh
  // activation or focus change may start another sample after navigation.
  if (tab.active && (change.status || "url" in change)) cancel();
});
chrome.windows.onFocusChanged.addListener(changed);
chrome.permissions.onRemoved.addListener(cancel);

// Exact ordinary DNS names only. Never request a wildcard, port, or URL.
export function validDomain(host) {
  return typeof host === "string" && host.length <= 253 && /\.[a-z]{2,63}$/.test(host)
    && host.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));
}

export function eligibleDomain(tab, allowed) {
  if (tab?.active !== true || tab.incognito !== false || tab.status !== "complete" || tab.pendingUrl) return null;
  try {
    const { protocol, username, password, hostname, port } = new URL(tab.url);
    if (protocol === "https:" && !username && !password && !port && validDomain(hostname)
        && allowed.includes("https://" + hostname + "/*")) return hostname;
  } catch { /* Chrome withholds the URL without site access. */ }
  return null;
}

export async function confirmDomain(active, permissions, recheck = active) {
  const before = await active();
  const allowed = await permissions();
  const domain = eligibleDomain(before, allowed);
  if (!domain) return null;
  const after = await recheck();
  return after?.id === before.id && after.windowId === before.windowId
    && eligibleDomain(after, allowed) === domain ? domain : null;
}

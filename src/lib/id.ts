/** getRandomValues also works on the phone's non-HTTPS LAN dashboard. */
export function newLocalId(prefix: string): string {
  return prefix + Array.from(crypto.getRandomValues(new Uint8Array(12)), (v) => v.toString(16).padStart(2, "0")).join("");
}

// A stable local identifier, not an authorization token. Avoid exposing absolute
// vault paths in links and shared task metadata. Works on the non-HTTPS LAN client.
export function fingerprint(value: string) {
  let a = 2166136261, b = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    a = Math.imul(a ^ value.charCodeAt(i), 16777619);
    b = Math.imul(b ^ value.charCodeAt(i), 0x85ebca6b);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

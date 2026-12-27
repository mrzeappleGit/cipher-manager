import { api, isSnapshot, isTauri } from "../api";
import { notify, withToast } from "./toast";

export interface PatchrookSummary {
  version: 1;
  login: string;
  status: "running" | "paused" | "offline" | "degraded";
  last_scan: number | null;
  enabled_repositories: number;
  repositories: number;
  open_prs: number;
  reviews_30d: number;
  findings_30d: number;
  calls_today: number;
  daily_limit: number;
  provider: "both" | "codex" | "claude" | "offline";
  recent: Array<{
    id: number;
    repo: string;
    number: number;
    head: string;
    title: string;
    timestamp: number;
    status: string;
    findings: number;
  }>;
}

export const isPatchrookDesktop = () => isTauri() && !isSnapshot();

// Match Rust before the URL parser can collapse dot segments, backslashes or
// empty credentials. Reconstruct links from the validated origin only.
export function patchrookOrigin(raw: string): string | null {
  const match = /^https:\/\/([a-z0-9.-]+\.ts\.net):8443\/?$/i.exec(raw);
  if (!match || match[0] !== raw) return null;
  const host = match[1].toLowerCase();
  if (host.length > 253 || host.split(".").some(label =>
    !label || label.length > 63 || label.startsWith("-") || label.endsWith("-")
  )) return null;
  try {
    const url = new URL(raw);
    return url.hostname === host ? url.origin : null;
  } catch {
    return null;
  }
}

export function openPatchrook(raw: string, reviewId?: number): void {
  if (!isPatchrookDesktop()) return;
  const origin = patchrookOrigin(raw);
  if (!origin || (reviewId !== undefined && (!Number.isSafeInteger(reviewId) || reviewId <= 0))) {
    notify.error("Invalid Patchrook link.");
    return;
  }
  const url = reviewId === undefined ? `${origin}/` : `${origin}/#/reviews/${reviewId}`;
  // A browser-launch error may include the URL. Never put it in the toast.
  void withToast(api.openUrl(url).catch(() => { throw new Error("Check your default browser."); }), {
    error: "Couldn’t open Patchrook",
  });
}

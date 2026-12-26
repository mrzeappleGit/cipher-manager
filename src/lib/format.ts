import { differenceInCalendarDays, format, parseISO } from "date-fns";

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  const v = n / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

/** Compact number: 1234 -> 1.2K, 3_400_000 -> 3.4M */
export function formatCompact(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (Math.abs(n) < 1000) return `${n}`;
  const units = [
    { v: 1e12, s: "T" },
    { v: 1e9, s: "B" },
    { v: 1e6, s: "M" },
    { v: 1e3, s: "K" },
  ];
  for (const u of units) {
    if (Math.abs(n) >= u.v) {
      const val = n / u.v;
      return `${val >= 100 ? Math.round(val) : val.toFixed(1)}${u.s}`;
    }
  }
  return `${n}`;
}

export function formatCost(n: number): string {
  if (!Number.isFinite(n)) return "$0.00";
  if (n === 0) return "$0.00";
  if (n < 0.01) return "<$0.01";
  if (n < 1000) return `$${n.toFixed(2)}`;
  return `$${formatCompact(n)}`;
}

// One date format everywhere: "Dec 21" or "Mon, Dec 21", with the year only when it is not this one.
// One time format: "2:30 PM".

function write(iso: string | null | undefined, pattern: string, none = "—"): string {
  if (!iso) return none;
  try {
    const d = parseISO(iso);
    const [day, time = ""] = pattern.split("|");
    return format(d, day + (d.getFullYear() === new Date().getFullYear() ? "" : ", yyyy") + time);
  } catch {
    return none;
  }
}

export const formatDate = (iso: string | null | undefined): string => write(iso, "MMM d");

export const formatDateTime = (iso: string | null | undefined): string => write(iso, "MMM d|, h:mm a");

/** The same for a time in milliseconds. "" for one that can't be right: a broken moment must not take a panel down. */
export const formatStamp = (ms: number): string => (ms > 0 && ms <= 8.64e15 ? formatDateTime(new Date(ms).toISOString()) : "");

export const formatDay = (day: string): string => (!day || day === "unknown" ? "Undated" : write(day, "EEE, MMM d", day));

/** How long ago: "12 min ago", "3 hours ago", "yesterday", then the date after a week. */
export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return "never";
  const then = parseISO(iso);
  const minutes = Math.floor((Date.now() - then.getTime()) / 60_000);
  if (Number.isNaN(minutes)) return "—";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const days = differenceInCalendarDays(new Date(), then);
  const hours = Math.round(minutes / 60);
  if (days === 0 || hours < 6) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return formatDate(iso);
}

const capital = (word: string) => (word === "gpt" ? "GPT" : word.charAt(0).toUpperCase() + word.slice(1));

/** "claude-opus-4-8" -> "Opus 4.8", "gpt-6.3-astra" -> "GPT 6.3 Astra" */
export function prettyModel(model: string): string {
  if (!model) return "Unknown";
  const idx = model.lastIndexOf("claude-");
  // Other makers' names only differ in their numbers and last words, so nothing is left out.
  if (idx < 0 && modelFamily(model) === "other") return model.split("-").map(capital).join(" ");
  const tail = idx >= 0 ? model.slice(idx + "claude-".length) : model;
  const parts = tail.split("-");
  const nums = parts.filter((p) => /^\d{1,2}$/.test(p));
  // Find the family name wherever it sits so legacy ids like
  // "claude-3-5-sonnet-20241022" render as "Sonnet 3.5", not "3 5".
  const fam = modelFamily(model);
  const family = fam !== "other" ? fam : parts.find((p) => /[a-z]/i.test(p)) ?? tail;
  const label = capital(family);
  return nums.length ? `${label} ${nums.join(".")}` : label;
}

export type ModelFamily = "opus" | "sonnet" | "haiku" | "other";

export function modelFamily(model: string): ModelFamily {
  const m = model.toLowerCase();
  if (m.includes("opus")) return "opus";
  if (m.includes("sonnet")) return "sonnet";
  if (m.includes("haiku")) return "haiku";
  return "other";
}

/** The folder a file is in. */
export const parentOf = (p: string): string => {
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return i > 0 ? p.slice(0, i) : p;
};

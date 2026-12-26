import type { DocFile, SearchResult } from "../types";
import { fingerprint } from "./id";

export function sessionLink({ projectId, sessionId, messageUuid }: Pick<SearchResult, "projectId" | "sessionId" | "messageUuid">) {
  return "/projects/" + encodeURIComponent(projectId) + "/sessions/" + encodeURIComponent(sessionId)
    + (messageUuid ? "?msg=" + encodeURIComponent(messageUuid) : "");
}

// Bind a result to the configured root at search time. The query string
// cannot choose a folder or provide a path directly to a filesystem API.
export const noteScope = (root: string) => fingerprint(root.trim().replaceAll("\\", "/").replace(/\/+$/, ""));

export function noteLink(root: string, rel: string, kind: "notes" | "vault" = "notes") {
  return "/documents?" + new URLSearchParams({ kind, scope: noteScope(root), rel: rel.replaceAll("\\", "/") });
}

function relative(name: string) {
  const value = name.replaceAll("\\", "/");
  if (/[:\x00-\x1f]/.test(value) || !/\.md$/i.test(value)
      || value.split("/").some(part => !part || part === "." || part === "..")) return "";
  return value;
}

export function listedNote(files: DocFile[], rel: string) {
  const name = relative(rel);
  if (!name) return null;
  const matches = files.filter(f => f.kind === "vault" && relative(f.name) === name);
  return matches.length === 1 ? matches[0] : null;
}

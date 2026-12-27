// What the Projects, Project, Session and Cleanup pages share.

import { Fragment, type ReactNode } from "react";
import { prettyModel } from "../lib/format";

/** The rows of a group, right under its head. The column heads stand on the group's own line. */
export function GroupTable({ heads, children, separateHead = false }: { heads: ReactNode; children: ReactNode; separateHead?: boolean }) {
  return (
    <table className={`tbl group-table table-fixed ${separateHead ? "" : "md:on-head"} [&_td]:h-auto [&_td]:py-1.5 md:[&_td]:align-baseline`}>
      <thead className="max-md:hidden">
        <tr>{heads}</tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

/** For the one link of a row or block that is `relative`: all of it can be clicked. */
export const WHOLE_ROW = "row-link font-medium after:absolute after:inset-0 md:my-0 md:py-0";

/** A folder that may wrap, but only between its parts. */
export function FolderPath({ path }: { path: string }) {
  return <>{path.split(/(?<=[\\/])/).map((part, i) => <Fragment key={i}>{part}<wbr /></Fragment>)}</>;
}

/** The tools besides Claude Code that write sessions. */
export const OTHER_TOOL: Record<string, string | undefined> = { codex: "Codex", antigravity: "Antigravity" };

/** "Opus 4.8, Sonnet 4.5", each name once. "<synthetic>" marks Claude Code's own notes, not a model. */
export const modelNames = (models: string[], most?: number) => [...new Set(models.filter((m) => m !== "<synthetic>").map(prettyModel))].slice(0, most).join(", ");

import { Fragment, useState } from "react";
import { api } from "../api";
import { Page } from "../components/Layout";
import { Bar, Button, cn, EmptyState, ErrorState, Loading, Modal, Notice, Section } from "../components/ui";
import { formatBytes, formatRelative } from "../lib/format";
import { notify } from "../lib/toast";
import { useAsync } from "../lib/useAsync";
import { GroupTable, WHOLE_ROW } from "./ProjectParts";

const ARCHIVE = <span className="whitespace-nowrap">~/.claude/cipher-archive</span>;

interface PendingAction {
  type: "delete" | "archive";
  projectId: string;
  sessionId: string;
  title: string;
}

export default function Cleanup() {
  const { data, error, loading, reload } = useAsync(() => api.getDiskStats(), []);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [busy, setBusy] = useState(false);
  const deleting = pending?.type === "delete";

  async function confirm() {
    if (!pending) return;
    setBusy(true);
    try {
      if (pending.type === "delete") {
        await api.deleteSession(pending.projectId, pending.sessionId);
        notify.success(`Deleted “${pending.title}”`);
      } else {
        await api.archiveSession(pending.projectId, pending.sessionId);
        notify.success(`Archived “${pending.title}”`);
      }
      setPending(null);
      reload();
    } catch (e) {
      notify.error(
        `Failed to ${pending.type}: ${String((e as { message?: string })?.message ?? e)}`
      );
    } finally {
      setBusy(false);
    }
  }

  const measuring = loading && <Loading label="Measuring disk usage…" />;
  const maxSize = data?.projects[0]?.sizeBytes ?? 1;

  return (
    <Page
      title="Cleanup"
      subtitle="Reclaim disk space from old Claude Code transcripts"
      // After a change the list stays while it is measured again.
      actions={data && measuring && <div className="-my-2">{measuring}</div>}
    >
      {!data && measuring}
      {!loading && error && <ErrorState message={error} onRetry={reload} />}
      {!error && data && (
        <>
          <div className="cleanup-head">
            <div>
              <p className="total">{formatBytes(data.totalBytes)}</p>
              <p>of transcripts in {data.projects.length} project {data.projects.length === 1 ? "folder" : "folders"} in ~/.claude/projects</p>
            </div>
            <Notice className="after-line early">
              This only affects Claude Code transcripts and logs. Your actual project code is never touched.{" "}
              <b>Archive</b> moves a session to {ARCHIVE}, <b>Delete</b> removes it permanently.
            </Notice>
          </div>

          <Section title="Projects" className="mt-7">
            {data.projects.length === 0 && <EmptyState title="Nothing to clean up." hint="Claude Code has not saved any transcripts here yet." />}
            {data.projects.length > 0 && (
              <GroupTable
                heads={
                  <>
                    <th><span className="sr-only">Name</span></th>
                    <th className="num w-22">Size</th>
                    <th className="num w-28 lg:w-36">Last used</th>
                    <th className="num w-36 lg:w-40">Sessions</th>
                  </>
                }
              >
                {data.projects.map((p) => {
                  const open = expanded === p.id;
                  return (
                    <Fragment key={p.id}>
                      <tr className="relative">
                        <td className="wrap-anywhere">
                          <div className="md:flex md:gap-5">
                            <div className="md:w-[45%] md:flex-none lg:w-[36%]">
                              <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? null : p.id)} className={cn(WHOLE_ROW, "md:block")}>
                                <span className={cn("list-item list-inside pl-3.25 -indent-3.25 marker:text-xs marker:text-muted", open ? "[list-style-type:disclosure-open]" : "[list-style-type:disclosure-closed]")}>
                                  {p.name}
                                </span>
                              </button>
                              <div className="pl-3.25 text-muted md:hidden">
                                {p.sessionCount} {p.sessionCount === 1 ? "session" : "sessions"}, {formatRelative(p.lastActivity)}
                              </div>
                            </div>
                            <Bar value={p.sizeBytes} max={maxSize} className="size-bar mt-1.5 max-md:ml-3.25 md:flex-1" />
                          </div>
                        </td>
                        <td className="num w-22 align-top max-md:pr-2.5">{formatBytes(p.sizeBytes)}</td>
                        <td className="num max-md:hidden">{formatRelative(p.lastActivity)}</td>
                        <td className="num max-md:hidden">{p.sessionCount}</td>
                      </tr>
                      {open && p.sessions.length === 0 && (
                        <tr><td className="text-muted"><div className="pl-3.25">No session files.</div></td></tr>
                      )}
                      {open && p.sessions.map((s) => {
                        const ask = (type: PendingAction["type"]) => setPending({ type, projectId: p.id, sessionId: s.id, title: s.title || s.id });
                        return (
                          <tr key={s.id} className="relative">
                            <td className="wrap-anywhere">
                              <div className="pl-3.25">
                                {s.title ? <span className="line-clamp-2" title={s.title}>{s.title}</span> : <code className="font-mono text-xs">{s.id}</code>}
                                <div className="flex min-h-10 items-center text-muted md:hidden">{formatRelative(s.lastActivity)}</div>
                              </div>
                              {/* Under the count of sessions; on a phone at the end of the row's second line. */}
                              <div className="absolute -right-0.5 bottom-1.5 whitespace-nowrap md:top-0 md:bottom-auto">
                                <Button variant="ghost" size="sm" title="Archive session" aria-label={`Archive ${s.title || s.id}`} disabled={loading} onClick={() => ask("archive")}>Archive</Button>
                                <Button variant="ghost" size="sm" title="Delete session" aria-label={`Delete ${s.title || s.id}`} className="enabled:text-error" disabled={loading} onClick={() => ask("delete")}>Delete</Button>
                              </div>
                            </td>
                            <td className="num align-top max-md:pr-2.5">{formatBytes(s.sizeBytes)}</td>
                            <td className="num max-md:hidden">{formatRelative(s.lastActivity)}</td>
                            <td className="max-md:hidden" />
                          </tr>
                        );
                      })}
                    </Fragment>
                  );
                })}
              </GroupTable>
            )}
          </Section>
        </>
      )}

      <Modal
        open={!!pending}
        title={deleting ? "Delete session?" : "Archive session?"}
        onClose={() => !busy && setPending(null)}
        actions={
          <>
            <Button onClick={() => setPending(null)} disabled={busy}>Cancel</Button>
            <Button variant={deleting ? "danger" : "primary"} onClick={confirm} disabled={busy}>
              {busy ? "Working…" : deleting ? "Delete permanently" : "Archive"}
            </Button>
          </>
        }
      >
        {deleting ? (
          <>Permanently delete the transcript for <b>“{pending?.title}”</b> and any subagent logs? This cannot be undone.</>
        ) : (
          <>Move the transcript for <b>“{pending?.title}”</b> to the archive folder? You can restore it later from {ARCHIVE}.</>
        )}
      </Modal>
    </Page>
  );
}

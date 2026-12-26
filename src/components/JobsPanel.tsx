import { useLayoutEffect, useRef } from "react";
import { api } from "../api";
import { formatRelative } from "../lib/format";
import { cancelJob, closeJobs, selectJob, useJobs } from "../lib/jobs";
import { withToast } from "../lib/toast";
import { useAsync } from "../lib/useAsync";
import type { Job } from "../types";
import { RunOutput, RunState } from "./RunOutput";
import { Button, EmptyState, Modal, Notice, Section } from "./ui";

/** A run of this session, or one from the audit log, which also knows its command. */
type Run = Omit<Job, "finishedAt"> & { command?: string };

export function JobsPanel() {
  const { jobs, history, open, selected } = useJobs();
  const { data: info } = useAsync(() => api.getAppInfo(), []);
  const shown = useRef<HTMLLIElement>(null);

  // Each poll moves the polled run to the front of the store; here every run keeps its place.
  const live: Run[] = [...jobs].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const logged: Run[] = history
    .filter((h) => !jobs.some((j) => j.id === h.id))
    .map((h) => ({ ...h, output: h.outputExcerpt, command: `$ ${h.bin} -p …${h.args ? ` ${h.args}` : ""}` }));
  const active = [...live, ...logged].find((r) => r.id === selected) ?? live[0] ?? logged[0];
  useLayoutEffect(() => {
    if (open) shown.current?.scrollIntoView({ block: "nearest" });
  }, [open, active?.id]);

  if (!open) return null;

  const list = (runs: Run[]) => (
    <ul>
      {runs.map((r) => {
        const chosen = r === active;
        const problem = `${r.status === "interrupted" ? "Completion unknown. " : ""}${r.recoveryError ?? ""}`;
        return (
          <li key={r.id} ref={chosen ? shown : undefined}>
            <button type="button" className="row flex-wrap gap-x-4 gap-y-0 max-md:py-2" aria-current={chosen || undefined} onClick={() => selectJob(r.id)}>
              <span className="min-w-0 flex-1 max-md:basis-full">{r.label}</span>
              <span className={chosen ? "flex md:w-44" : "flex text-muted md:w-44"}><RunState status={r.status} exitCode={r.exitCode} /></span>
              <span className={chosen ? "md:w-12" : "text-muted md:w-12"}>{r.filed ? `${r.filed} file${r.filed === 1 ? "" : "s"}` : ""}</span>
              <span className={chosen ? "text-right max-md:ml-auto md:w-24" : "text-right text-muted max-md:ml-auto md:w-24"}>{formatRelative(r.startedAt)}</span>
            </button>
            {chosen && (
              <div className="pt-2 pb-6">
                {problem && <Notice tone="warn">{problem}</Notice>}
                <RunOutput text={r.output} command={r.command} log={r.status === "failed" || r.skill === "sizzle"} none={r.status === "running" ? "Starting…" : "No output."} />
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  {r.cwd && <span className="selectable text-muted [overflow-wrap:anywhere]">Working folder: {r.cwd}</span>}
                  {r.status === "running" && <Button onClick={() => cancelJob(r.id)}>Stop run</Button>}
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );

  return (
    <Modal
      open
      size="lg"
      title="Jobs"
      onClose={closeJobs}
      actions={
        info?.auditPath && (
          <Button title={info.auditPath} onClick={() => withToast(api.revealPath(info.auditPath!), { error: "Couldn't open the audit log" })}>
            Audit log
          </Button>
        )
      }
    >
      {!active && <EmptyState title="No runs yet." hint="What skills, automations and missions do in the background shows up here." />}
      {list(live)}
      {logged.length > 0 && (
        <Section small title="From the audit log" right="Only the end of each output is kept" className={live.length ? "mt-7" : undefined}>
          {list(logged)}
        </Section>
      )}
    </Modal>
  );
}

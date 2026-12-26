import { Link } from "react-router-dom";
import { Page } from "../components/Layout";
import { useWork, WorkHistory } from "../components/continuity/Work";
import { WorkQuestions } from "../components/continuity/WorkQuestions";
import { isContinuityDesktop, type Snapshot } from "../lib/continuity/client";

export default function MyWork() {
  if (!isContinuityDesktop()) return null;
  return <Page fixed title="Ask about my work" back={{ to: "/chat", label: "Ask Cipher" }} actions={<>
    <Link className="link" to="/map">Project map</Link>
    <Link className="link" to="/goals">Goals &amp; approvals</Link>
    <Link className="link" to="/settings?tab=general">Review sources</Link>
  </>}>
    <WorkHistory>{s => <PrivateWork key={s.policyRevision} s={s} />}</WorkHistory>
  </Page>;
}

// A policy change unmounts this whole subtree, including the unsent draft.
function PrivateWork({ s }: { s: Snapshot }) {
  return <WorkQuestions {...useWork(s)} />;
}

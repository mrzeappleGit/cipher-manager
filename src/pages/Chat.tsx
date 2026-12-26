import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Page } from "../components/Layout";
import { ShellInput, ShellThread } from "../components/ShellThread";
import { Button } from "../components/ui";
import { clearChatDraft, isContinuityDesktop, readChatDraft } from "../lib/continuity/client";
import { newChat, useShell } from "../lib/shell";

export default function Chat() {
  const { messages, busy } = useShell();
  const [params] = useSearchParams();
  const [draft] = useState(readChatDraft);
  useEffect(clearChatDraft, []);
  return (
    <Page
      fixed
      title="Ask Cipher"
      subtitle="You can go on with this conversation from every page."
      actions={
        <>
          {isContinuityDesktop() && <Link to="/chat/work" className="btn" title="A private brief with sources, blockers and next steps, made on this PC">Ask about my work</Link>}
          {messages.length > 0 && <Button disabled={busy} onClick={newChat}>New chat</Button>}
        </>
      }
    >
      <div className="converse">
        {/* ShellThread scrolls the nearest .overflow-y-auto. */}
        <div className="overflow-y-auto"><ShellThread /></div>
        <div className="dock"><ShellInput autoFocus multiline={!!draft} initialText={draft || params.get("q") || ""} /></div>
      </div>
    </Page>
  );
}

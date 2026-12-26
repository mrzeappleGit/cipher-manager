import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import SessionView from "./SessionView";

vi.mock("../components/Layout", () => ({ Page: ({ title, actions, children }: any) => <main><h1>{title}</h1>{actions}{children}</main> }));
vi.mock("../api", () => {
  const say = (uuid: string, role: string, text: string, more = {}) => ({
    uuid, role, kind: role, text, timestamp: "2026-12-21T10:00:00Z", model: null, thinking: null, toolCalls: [], tokens: null, costUsd: 0, isSidechain: false, ...more,
  });
  return {
    isSnapshot: () => false,
    api: {
      loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}),
      getSession: vi.fn(async () => ({
        summary: { id: "s", title: "Fix the queue", models: [], messageCount: 5, sizeBytes: 0, startTime: "2026-12-21T10:00:00Z", tokens: {} },
        messages: [
          say("u1", "user", "Fix __init__ in **/queue.ts:\n    let a = *b*"),
          say("a1", "assistant", "", { thinking: "Where is it?" }),
          say("a2", "assistant", "Found it.", { toolCalls: [{ name: "Edit", inputPreview: '{"file_path":"src\\\\queue.ts","old_string":"let a\\nlet …[truncated]' }] }),
          say("r1", "user", "[tool result] first\n\n[tool result] second"),
          say("a3", "assistant", "Done.", { toolCalls: [{ name: "mcp__claude-in-chrome__browser_batch", inputPreview: '{"tabId":7,"actions":[{"name":"navigate","input":{"url":"https://exa …[truncated]' }] }),
        ],
      })),
    },
  };
});
afterEach(cleanup);

const open = (address: string) => render(
  <MemoryRouter initialEntries={[address]}>
    <Routes><Route path="/projects/:projectId/sessions/:sessionId" element={<><Link to={address}>Again</Link><SessionView /></>} /></Routes>
  </MemoryRouter>
);

it("tells tool results from your own words, names cut input and lands on the linked message", async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  open("/projects/p/sessions/s?msg=r1");
  await screen.findByText("Found it.");
  expect(screen.getAllByText("You")).toHaveLength(1);
  expect(screen.getAllByText("Claude")).toHaveLength(1);

  expect(document.querySelector("#msg-u1 p")!.textContent).toBe("Fix __init__ in **/queue.ts:\n    let a = *b*");

  const edit = document.getElementById("msg-a2")!;
  expect(within(edit).getByText("old string").nextElementSibling!.textContent).toBe("let a\nlet …[truncated]");

  const batch = document.getElementById("msg-a3")!;
  expect(batch.querySelector("summary")!.textContent).toMatch(/^browser_batch \(claude-in-chrome\)/);
  expect([...batch.querySelectorAll("dt")].map((d) => d.textContent)).toEqual(["tabId", "actions"]);
  expect(within(batch).getByText("actions").nextElementSibling!.textContent).toContain('"url": "https://exa"');

  const result = document.getElementById("msg-r1")!;
  expect([...result.querySelectorAll("details[open] pre")].map((p) => p.textContent)).toEqual(["first", "second"]);
  expect(result.getAttribute("aria-current")).toBe("true");
  expect(scroll.mock.contexts).toEqual([result]);
  expect(document.activeElement).toBe(result);
  expect(screen.queryByText(/no longer available/)).toBeNull();

  fireEvent.click(screen.getByLabelText("Thinking"));
  expect(document.getElementById("msg-a1")).toBeNull();

  // The same search result chosen once more.
  screen.getByText("Again").focus();
  fireEvent.click(screen.getByText("Again"));
  expect(document.activeElement).toBe(result);
});

it("says so when the linked message is gone, and shows the transcript", async () => {
  open("/projects/p/sessions/s?msg=lost");
  await screen.findByText("Found it.");
  expect(screen.getByText(/no longer available. Showing the full transcript/).closest("[role=status]")).toBeTruthy();
});

it("lists what you asked, finds words also in a closed line, and opens it at its place", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  open("/projects/p/sessions/s");
  const side = within(await screen.findByRole("complementary", { name: "Find in this session" }));
  expect(side.getAllByRole("listitem")).toHaveLength(1); // a tool result is not what you asked
  fireEvent.change(side.getByRole("searchbox"), { target: { value: "SRC\\queue" } });
  await side.findByText("1 message");
  expect(document.querySelector("#msg-a2 details[open]")).toBeNull();
  fireEvent.click(side.getByRole("button"));
  expect(document.activeElement).toBe(document.getElementById("msg-a2"));
  expect(document.querySelector("#msg-a2 details[open]")).toBeTruthy();
  // Looking for something else doesn't close what you are reading.
  fireEvent.change(side.getByRole("searchbox"), { target: { value: "" } });
  await side.findByText("What you asked");
  expect(document.querySelector("#msg-a2 details[open]")).toBeTruthy();
});

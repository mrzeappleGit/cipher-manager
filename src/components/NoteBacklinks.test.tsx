import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NoteBacklinks, noteLabel, type NoteBacklinksProps } from "./NoteBacklinks";

afterEach(cleanup);

const rows = [
  { rel: "projects/atlas/kickoff.md", snippet: "We agreed to follow [[Plan]] for launch." },
  { rel: "inbox.md", snippet: "see [[Plan]]" },
];
function setup(over: Partial<NoteBacklinksProps> = {}) {
  const props = { rows, loading: false, error: false, partial: false, onOpen: vi.fn(), onRetry: vi.fn(), ...over };
  return { props, ...render(<NoteBacklinks {...props} />) };
}
const group = () => screen.getByRole("region", { name: "Linked from" });

it("names a note by its file, with its folder and the day in the name", () => {
  expect(noteLabel("projects/atlas/kickoff.md")).toEqual({ name: "Kickoff", folder: "projects/atlas", day: undefined });
  expect(noteLabel("projects\\my-notes.MD")).toMatchObject({ name: "My notes", folder: "projects" });
  expect(noteLabel("output/people/sam-rivera.md").name).toBe("Sam Rivera");
  expect(noteLabel("CLAUDE.md")).toMatchObject({ name: "CLAUDE.md", folder: "" });
  expect(noteLabel("output/briefs/2026-12-21-brief.md")).toMatchObject({ name: "Morning brief, Dec 21", day: "2026-12-21" });
  expect(noteLabel("output/briefs/brief-2026-12-21.md").name).toBe("Morning brief, Dec 21");
  expect(noteLabel("output/meetings/2026-12-22 1-1 with Sam.md").name).toBe("1-1 with Sam");
  expect(noteLabel("daily/2026-12-22.md").name).toContain("Dec 22");
});

it("opens a short list with count, folder context and snippets, and opens a source by rel", () => {
  const { props } = setup();
  expect(group()).toHaveTextContent("2 notes");
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(within(items[0]).getByText("Kickoff")).toBeInTheDocument();
  expect(within(items[0]).getByText("projects/atlas")).toBeInTheDocument();
  expect(items[0]).toHaveTextContent("We agreed to follow Plan for launch.");
  expect(within(items[1]).getByText("Vault root")).toBeInTheDocument();
  fireEvent.click(within(items[0]).getByRole("button"));
  expect(props.onOpen).toHaveBeenCalledWith("projects/atlas/kickoff.md");
});

it("renders markup in filenames and snippets as plain text", () => {
  setup({ rows: [{ rel: "x/<img src=x onerror=alert(1)>.md", snippet: "<b>bold</b> & <script>bad()</script>" }] });
  expect(document.querySelector("img, script, b b, span b")).toBeNull();
  expect(screen.getByText(/^<b>bold<\/b> & <script>bad/)).toBeInTheDocument();
  expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
});

it("takes Markdown's own marks off the line, and nothing else", () => {
  setup({ rows: [{ rel: "a.md", snippet: "- **Sam** asked about [[folder/Plan|the plan]] and `[[Costs]]`, 5 * 3 - 2" }, { rel: "b.md", snippet: "## #tags stay" }] });
  expect(group()).toHaveTextContent("Sam asked about the plan and Costs, 5 * 3 - 2");
  expect(screen.getByText("#tags stay")).toBeInTheDocument();
});

it("lists many results beside the text and shortens long snippets", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ rel: `n/note ${i}.md`, snippet: "word ".repeat(80) }));
  setup({ rows: many });
  expect(group()).toHaveTextContent("30 notes");
  expect(screen.getAllByRole("listitem")).toHaveLength(30);
  const snippet = screen.getAllByText(/word/)[0].textContent!;
  expect(snippet.length).toBeLessThanOrEqual(160);
  expect(snippet.endsWith("…")).toBe(true);
});

it("shows scanning state without a count", () => {
  setup({ rows: [], loading: true });
  expect(screen.getByText("Looking for notes that link here…")).toBeVisible();
  expect(group()).not.toHaveTextContent(/\d|No notes/);
  expect(group()).toHaveAttribute("aria-busy", "true");
});

it("explains an error and retries, without losing the focus", () => {
  const { props } = setup({ rows: [], error: true });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't look for notes that link here.");
  expect(group()).not.toHaveTextContent("No notes link here.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(props.onRetry).toHaveBeenCalledOnce();
  expect(group()).toHaveFocus();
});

it("counts a partial scan as a minimum and explains it, also when it found nothing", () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ rel: `n/${i}.md`, snippet: "" }));
  const { props, rerender } = setup({ rows: many, partial: true });
  expect(group()).toHaveTextContent("8+ notes");
  expect(screen.getByText(/may be missing/i)).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  rerender(<NoteBacklinks {...props} rows={[]} />);
  expect(screen.getByText(/may be missing/i)).toBeVisible();
  expect(screen.queryByText("No notes link here.")).toBeNull();
});

it("says so when nothing links here", () => {
  setup({ rows: [] });
  expect(screen.getByText("No notes link here.")).toBeInTheDocument();
  expect(screen.queryByRole("list")).toBeNull();
});

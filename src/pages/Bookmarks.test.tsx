import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { addBookmark } from "../lib/bookmarkStore";
import BookmarksPage from "./Bookmarks";

vi.mock("../components/Layout", () => ({ Page: ({ title, actions, children }: any) => <main><h1>{title}</h1>{actions}{children}</main> }));
vi.mock("../api", () => ({
  isTauri: () => true, isSnapshot: () => false, isWebServer: () => false,
  api: {
    loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}),
    listBookmarks: vi.fn(async () => []), snapshotUrl: vi.fn(async () => ""), openInBrave: vi.fn(async () => {}),
  },
}));
afterEach(cleanup);

it("takes a picture again once, not on every way back to the grid", async () => {
  addBookmark("Rain", "web", "https://rain.example", "");
  render(<BookmarksPage />);
  fireEvent.click(screen.getByText("Grid"));
  await act(async () => fireEvent.click(screen.getByText("Take the picture again")));
  const taken = () => vi.mocked(api.snapshotUrl).mock.calls.filter(([, again]) => again).length;
  expect(taken()).toBe(1);
  fireEvent.click(screen.getByText("List"));
  await act(async () => fireEvent.click(screen.getByText("Grid")));
  expect(taken()).toBe(1);
  fireEvent.click(screen.getByText("Remove bookmark"));
});

it("renames without opening the page, and a filter shows what a folded group holds", async () => {
  addBookmark("Clips", "web", "https://clips.example", "Stream");
  render(<BookmarksPage />);
  const rename = (key: string) => {
    fireEvent.click(screen.getByText("Rename"));
    const field = screen.getByLabelText("Name");
    fireEvent.change(field, { target: { value: `By ${key}` } });
    expect(fireEvent.keyDown(field, { key })).toBe(false); // or the same key press would open the page
  };
  rename("Escape");
  expect(screen.getByText("Clips")).toBeTruthy();
  rename("Enter");
  expect(document.activeElement).toBe(screen.getByText("By Enter").closest("button"));
  expect(api.openInBrave).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText("Stream", { selector: "summary" }));
  expect(screen.queryByText("By Enter")).toBeNull();
  fireEvent.change(screen.getByLabelText("Filter bookmarks"), { target: { value: "enter" } });
  fireEvent.click(screen.getByText("By Enter"));
  expect(api.openInBrave).toHaveBeenCalledExactlyOnceWith("https://clips.example");
});

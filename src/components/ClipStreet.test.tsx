import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { clipStreet } from "../lib/clipStreet";
import { ClipStreet } from "./ClipStreet";

afterEach(cleanup);

it("selects cartridges by time and opens the highlighted clip from the keyboard", () => {
  const pick = vi.fn();
  const street = clipStreet([
    { id: "exit", start: 170, end: 190, level: 92, figure: "92", word: "hot" },
    { id: "entry", start: 20, end: 44, level: 40, figure: "40", word: "" },
  ], 360, 14, 0.6);
  function Timeline() {
    const [over, onOver] = useState<string | null>(null);
    return <ClipStreet street={street} width={360} best="exit" over={over} onOver={onOver} onPick={pick} label={(name) => name} />;
  }
  render(<Timeline />);
  const bar = screen.getByRole("listbox", { name: "Clips by recording time" });
  expect(screen.getAllByRole("option").map(option => option.getAttribute("aria-label"))).toEqual(["entry", "exit"]);
  fireEvent.focus(bar);
  fireEvent.keyDown(bar, { key: "Home" });
  expect(bar.getAttribute("aria-activedescendant")).toBe(screen.getByRole("option", { name: "entry", selected: true }).id);
  fireEvent.keyDown(bar, { key: "ArrowRight" });
  fireEvent.keyDown(bar, { key: "Enter" });
  expect(pick).toHaveBeenCalledWith("exit");
});

import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { formatStamp } from "../../lib/format";
import { Evidence, sourceName, When } from "./parts";

it("shows a moment, and nothing for one that can't be right", () => {
  const at = new Date(2026, 11, 22, 9, 5).getTime();
  expect(formatStamp(at)).toContain("9:05 AM");
  expect(render(<When at={at} />).container.querySelector("time")?.dateTime).toBe(new Date(at).toISOString());
  for (const wrong of [0, -1, NaN, Infinity, 9e15]) {
    expect(formatStamp(wrong)).toBe("");
    expect(render(<When at={wrong} />).container.innerHTML).toBe("");
  }
});

it("lists evidence with its source, and leaves the comma out without a time", () => {
  render(<Evidence items={[{ label: sourceName("vision-blender"), text: "first\nsecond" }]} />);
  expect(screen.getByRole("term").textContent).toBe("Blender screenshot");
  expect(screen.getByRole("definition").textContent).toBe("first\nsecond");
});

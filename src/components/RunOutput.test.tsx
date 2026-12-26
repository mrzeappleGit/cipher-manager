import { expect, it } from "vitest";
import { outputParts } from "./RunOutput";

it("keeps a run's steps apart from its words", () => {
  expect(outputParts("· session started (opus)\n▸ Bash ls *.md\n\nTwo notes:\n\n- one\n- two\n▸ Read a.md\n")).toEqual([
    { log: true, text: "· session started (opus)\n▸ Bash ls *.md\n" },
    { log: false, text: "Two notes:\n\n- one\n- two" },
    { log: true, text: "▸ Read a.md\n" },
  ]);
  expect(outputParts("\n\n")).toEqual([]);
});

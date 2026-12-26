import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { Skill } from "../types";
import SkillsPage from "./Skills";

const io = vi.hoisted(() => ({ skills: [] as unknown[] }));
vi.mock("../api", () => ({
  isSnapshot: () => false, isTauri: () => true,
  api: { getAudit: vi.fn(async () => []), getSkills: vi.fn(async () => io.skills), loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}) },
}));
vi.mock("../components/Layout", () => ({ Page: ({ actions, children }: { actions: React.ReactNode; children: React.ReactNode }) => <div>{actions}{children}</div> }));

const skill = (i: number, more: Partial<Skill> = {}) => ({ id: `s${i}`, name: `Skill ${i}`, description: "Does it.", domain: null, model: null, path: "", sizeBytes: 1, modified: null, ...more });
const open = () => render(<MemoryRouter><SkillsPage /></MemoryRouter>);
afterEach(cleanup);

it("finds one of many skills by name, group or what it does", async () => {
  io.skills = [...Array.from({ length: 12 }, (_, i) => skill(i)), skill(12, { name: "Voice", domain: "daily", description: "Reads a brief aloud." })];
  open();
  const field = await screen.findByLabelText("Find a skill");
  fireEvent.change(field, { target: { value: "ALOUD daily" } });
  expect(screen.getByRole("button", { name: "Voice" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Skill 3" })).toBeNull();
  fireEvent.change(field, { target: { value: "nothing like it" } });
  expect(screen.getByText("No skill matches “nothing like it”.")).toBeTruthy();
});

it("needs no such field for a few", async () => {
  io.skills = [skill(1), skill(2)];
  open();
  await screen.findByRole("button", { name: "Skill 1" });
  expect(screen.queryByLabelText("Find a skill")).toBeNull();
});

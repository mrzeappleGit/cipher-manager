import { expect, it, vi } from "vitest";
import { proposeArchitecture } from "./architect";
import { fmtClock } from "./deck";

const skill = (slug: string, time?: string) => ({ slug, domain: "news", name: slug, description: "", steps: ["Read"], model: null, automation: time ? { time, why: "" } : null });
vi.mock("./ai", () => ({ runPrompt: vi.fn(async () => JSON.stringify({ skills: [skill("early", "7:30"), skill("late", "17:00"), skill("vague", "in the morning"), skill("never")] })) }));

it("only schedules what the app can run", async () => {
  const skills = await proposeArchitecture("I read the news", []);
  expect(skills.map((s) => s.automation?.time)).toEqual(["07:30", "17:00", undefined, undefined]);
  expect([fmtClock("07:30"), fmtClock("7:30")]).toEqual(["7:30 AM", "7:30"]);
});

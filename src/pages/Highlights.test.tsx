import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import Highlights from "./Highlights";
import { api } from "../api";
import { vodLength } from "../lib/clips";
import { getSettings, setSettings, settingsReady } from "../lib/settings";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
vi.mock("../components/Layout", () => ({ Page: ({ title, children }: any) => <main><h1>{title}</h1>{children}</main> }));
vi.mock("../lib/meetingRec", () => ({ captionStt: vi.fn(), ensureWhisperx: vi.fn() }));
vi.mock("../api", () => {
  const clip = (name: string, more = {}) => ({ name, path: `D:/clips/job-1/${name}`, vertical: false, score: 0, audioScore: 0, reason: "", aiScored: false, start: 0, end: 0, ...more });
  return { isTauri: () => true, api: {
    loadAppState: vi.fn(async () => null), saveAppState: vi.fn(async () => {}),
    listJobs: vi.fn(async () => [{ id: "job-1", skill: "sizzle", status: "done", output: "Done" }]),
    listClips: vi.fn(async () => [
      clip("compilation_02_v.mp4", { vertical: true }),
      clip("clip_00.mp4", { score: 11.5, start: 5, end: 25 }),
      clip("clip_01_v_cap.mp4", { score: 92, aiScored: true, reason: "The boss falls", vertical: true, start: 742, end: 781 }),
    ]),
    sizzleSource: vi.fn(async () => "D:/clips/job-1/source.mp4"),
  } };
});
afterEach(cleanup);

it("writes a stream's length like the calendar does", () => {
  expect(["3h12m8s", "2h4m0s", "45m12s", "38s"].map(vodLength)).toEqual(["3h 12m", "2h 4m", "45m", "38s"]);
});

it("shows a joined video also when the list of clips is cut short", async () => {
  const one = (i: number) => ({ name: `clip_${i}.mp4`, path: `D:/clips/job-1/clip_${i}.mp4`, vertical: false, score: 90 - i, audioScore: 0, reason: "", aiScored: true, start: i * 60, end: i * 60 + 20 });
  vi.mocked(api.listClips).mockResolvedValueOnce([{ ...one(99), name: "compilation_02.mp4", score: 0, start: 0, end: 0 }, ...Array.from({ length: 20 }, (_, i) => one(i))] as any);
  render(<MemoryRouter><Highlights /></MemoryRouter>);
  expect(await screen.findByText("Show 10 more")).toBeTruthy();
  const row = screen.getByText("Compilation 2").closest("li")!;
  fireEvent.pointerEnter(row);
  expect(document.querySelector(".pointed")!.textContent).toContain("clip_0.mp4"); // it has no house, so the best clip stays named
});

it("names each clip and its facts, and keeps the facecam boxes in shape inside the picture", async () => {
  await settingsReady;
  setSettings({ sizzleFacecam: null, sizzleFacecamOn: true });
  render(<MemoryRouter><Highlights /></MemoryRouter>);
  await screen.findByRole("region", { name: "2 clips" }); // the compilation is made of them
  const text = (e: Element) => [...e.querySelectorAll("span, h3, .file")].filter((x) => !x.children.length && x.textContent).map((x) => x.textContent).join(" | ");
  expect([...document.querySelectorAll(".clip-columns > li")].map(text)).toEqual([
    "0:05 to 0:25, 20 s | clip_00.mp4",
    "12:22 to 13:01, 39 s, vertical, with captions | The boss falls | clip_01_v_cap.mp4",
  ]);
  expect([...document.querySelectorAll(".clip-rows > li")].map(text)).toEqual(["Compilation 2 | compilation_02_v.mp4 | vertical"]);
  expect([...document.querySelectorAll(".clip-board text")].map((e) => e.textContent).sort()).toEqual(["+11.5dB, spicy", "92hot"]);

  // The street by keyboard: the clip under the house is a key away.
  const street = screen.getByRole("listbox");
  fireEvent.keyDown(street, { key: "End" });
  expect(screen.getByRole("option", { selected: true }).getAttribute("aria-label")).toBe("12:22 to 13:01, score 92, hot: The boss falls");
  fireEvent.keyDown(street, { key: "Enter" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Play The boss falls" }));

  fireEvent.click(screen.getByLabelText("Vertical, 9:16"));
  fireEvent.click(screen.getByText("Set layout"));
  const game = await screen.findByLabelText("Gameplay box");
  fireEvent.loadedMetadata(document.querySelector("video")!); // reports no size here, so 16:9
  for (let i = 0; i < 20; i++) fireEvent.keyDown(game, { key: "ArrowDown" });
  for (let i = 0; i < 20; i++) fireEvent.keyDown(screen.getByLabelText("Camera box"), { key: "ArrowRight" });
  fireEvent.keyDown(game, { key: "ArrowRight", shiftKey: true });
  fireEvent.click(screen.getByText("Save layout"));
  const { cam, game: play } = getSettings().sizzleFacecam!;
  expect((cam.w * 16) / 9 / cam.h).toBeCloseTo(1080 / 640);
  expect((play.w * 16) / 9 / play.h).toBeCloseTo(1080 / 1280);
  expect(play).toMatchObject({ y: 0, h: 1 });
  expect(cam.x + cam.w).toBeCloseTo(1);
});

import { beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({
  call: vi.fn(async () => {}),
  prompt: vi.fn(async (): Promise<string> => ""),
  live: vi.fn(async (): Promise<boolean | null> => null),
  settings: { haUrl: "http://homeassistant.local:8123", haToken: "", haAnnounceEntity: "", haStreamEntity: "" },
}));
vi.mock("../api", () => ({ api: { haCallService: h.call } }));
vi.mock("./ai", () => ({ runPrompt: h.prompt }));
vi.mock("./creator", () => ({ twitchIsLive: h.live }));
vi.mock("./settings", () => ({ getSettings: () => h.settings }));
vi.mock("./secrets", () => ({ keyRef: (id: string) => `{{secret:${id}}}` }));

import { announceEcho, spokenTasks, syncStreamFlag } from "./echo";

beforeEach(() => {
  h.call.mockClear();
  h.prompt.mockReset();
});

test("off while no entity is set", async () => {
  h.settings.haAnnounceEntity = " ";
  await announceEcho("hi");
  expect(h.call).not.toHaveBeenCalled();
});

test("sends the text to the notify entity", async () => {
  h.settings.haAnnounceEntity = "notify.echo_announce";
  await announceEcho("Standup starts in 2 minutes");
  expect(h.call).toHaveBeenCalledWith(
    "http://homeassistant.local:8123",
    "{{secret:ha-token}}",
    "notify",
    "send_message",
    "notify.echo_announce",
    "Standup starts in 2 minutes"
  );
});

test("a script entity is called by its own name, with no target", async () => {
  h.settings.haAnnounceEntity = "script.announce";
  await announceEcho("hi");
  expect(h.call).toHaveBeenCalledWith("http://homeassistant.local:8123", "{{secret:ha-token}}", "script", "announce", "", "hi");
});

test("markup characters that silence Alexa are spoken or dropped", async () => {
  h.settings.haAnnounceEntity = "script.announce";
  await announceEcho("Next meeting: Salt & Pepper, Q&A <draft>");
  expect((h.call.mock.calls[0] as unknown[])[5]).toBe("Next meeting: Salt and Pepper, Q and A  draft ");
});

test("spokenTasks uses the AI sentence, and falls back to the count", async () => {
  h.prompt.mockResolvedValueOnce('"Two things due today: the report and the banner."');
  expect(await spokenTasks(["A", "B"], "due today", "2 due today")).toBe(
    "Two things due today: the report and the banner."
  );
  h.prompt.mockRejectedValueOnce(new Error("no key"));
  expect(await spokenTasks(["A", "B"], "due today", "2 due today")).toBe("2 due today.");
  expect(await spokenTasks([], "due today", "0 due today")).toBe("0 due today.");
  expect(h.prompt).toHaveBeenCalledTimes(2); // nothing to name → no AI call
});

test("the stream flag is written only when live state changes", async () => {
  h.settings.haStreamEntity = "input_boolean.streaming";
  const svc = () => h.call.mock.calls.map((c) => (c as unknown[])[3]);
  h.live.mockResolvedValue(null); // Twitch not set up
  await syncStreamFlag();
  expect(svc()).toEqual([]);
  h.live.mockResolvedValue(true);
  await syncStreamFlag();
  await syncStreamFlag();
  h.live.mockResolvedValue(false);
  await syncStreamFlag();
  expect(svc()).toEqual(["turn_on", "turn_off"]);
});

import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SchedulePage from "./Schedule";

const push = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../api", () => ({ api: { pushScheduleSite: push } }));
vi.mock("../components/Layout", () => ({ Page: ({ title, children }: any) => <main><h1>{title}</h1>{children}</main> }));
vi.mock("../lib/settings", () => ({ getSettings: () => ({ sshHost: "publish", scheduleRemotePath: "/site/schedule.json" }) }));
vi.mock("../lib/toast", () => ({ notify: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); push.mockClear(); vi.restoreAllMocks(); });

it("publishes only messages from the same-origin schedule frame", () => {
  // The frame gets a window of its own without fetching the HTML from a server.
  const setAttribute = HTMLIFrameElement.prototype.setAttribute;
  vi.spyOn(HTMLIFrameElement.prototype, "setAttribute").mockImplementation(function (this: HTMLIFrameElement, name, value) {
    if (name !== "src") setAttribute.call(this, name, value);
  });
  const source = {} as Window;
  vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockReturnValue(source);
  render(<SchedulePage />);
  const data = { type: "cipher-push-schedule", json: "[]" };
  window.dispatchEvent(new MessageEvent("message", { data, source, origin: "https://untrusted.example" }));
  window.dispatchEvent(new MessageEvent("message", { data, source: window, origin: window.location.origin }));
  expect(push).not.toHaveBeenCalled();
  window.dispatchEvent(new MessageEvent("message", { data, source, origin: window.location.origin }));
  expect(push).toHaveBeenCalledExactlyOnceWith("[]", "publish", "/site/schedule.json");
});

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../lib/stt", () => ({ sttProvider: () => "openai", transcribe: vi.fn() }));
vi.mock("../lib/toast", () => ({ notify: { error: vi.fn(), success: vi.fn() } }));
import { MicButton } from "./MicButton";

afterEach(cleanup);

it("turns the microphone off again when it is handed over after the button is gone, and asks for it once", async () => {
  let hand!: (stream: unknown) => void;
  const ask = vi.fn(() => new Promise((resolve) => { hand = resolve; }));
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: ask } });
  const stop = vi.fn();
  const { unmount } = render(<MicButton onText={() => {}} />);
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(screen.getByRole("button"));
  expect(ask).toHaveBeenCalledTimes(1);
  unmount();
  await act(async () => hand({ getTracks: () => [{ stop }] }));
  expect(stop).toHaveBeenCalledTimes(1);
});

import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { CartridgeArt, cartridgeStyle, LabelArt } from "./CartridgeArt";

function cartridge(name: string, count: number) {
  return <CartridgeArt name={name} count={count} selected={false} {...cartridgeStyle(name)} />;
}

it("matches the six labels and keeps an unknown project separate from them", () => {
  const names = ["HelpBot", "video-cutter", "Puzzle game", "travel_planner", "podcast notes", "cartoon-lab"];
  expect(names.map(name => cartridgeStyle(name).art)).toEqual([0, 1, 2, 3, 4, 5]);
  const styles = names.map(name => renderToStaticMarkup(<LabelArt art={cartridgeStyle(name).art} />));
  expect(new Set(styles).size).toBe(6);
  expect(cartridgeStyle("cipherManager")).toEqual(cartridgeStyle("CIPHER-MANAGER"));
  expect(cartridgeStyle("cipherManager").art).toBeGreaterThanOrEqual(6);
});

it("tapers the case height without changing the session count", () => {
  const samples = [0, 1, 3, 6, 8, 12, 16, 35, 99, 200000].map(count => renderToStaticMarkup(cartridge("Tools", count)));
  const heights = samples.map(svg => Number(svg.match(/viewBox="0 0 164 (\d+)"/)?.[1]));
  expect(heights.slice(0, 6)).toEqual([151, 154, 159, 167, 172, 183]);
  expect(heights).toEqual([...heights].sort((a, b) => a - b));
  expect(heights.at(-1)).toBe(199);
  expect(samples[0]).toContain(">0 sessions<");
  expect(samples[1]).toContain(">1 session<");
  expect(samples.at(-1)).toContain(">200K sessions<");
});

it("escapes project text, clips long names and uses separate gradients", () => {
  const svg = renderToStaticMarkup(<>{cartridge("<script>", 0)}{cartridge("x".repeat(90), 0)}</>);
  expect(svg).toContain("&lt;script&gt;");
  expect(svg).toContain("…</text>");
  expect(svg).not.toContain("<script>");
  const gradients = [...svg.matchAll(/<linearGradient id="([^"]+)"/g)].map(m => m[1]);
  expect(new Set(gradients).size).toBe(2);
});

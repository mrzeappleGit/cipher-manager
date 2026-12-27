import { useId, type ReactElement } from "react";
import { measure } from "../lib/city";
import { formatCompact } from "../lib/format";

// A name that tells the kind of project gets that kind's label: assistant, video, game, travel, broadcast, animation.
// Other projects get a folder in their own stable colour.
const cases = [
  { key: /bot$|assistant/, color: "#81b8ff" },
  { key: /clips?$|video|film/, color: "#ffb578" },
  { key: /game|yyp$|godot|unreal/, color: "#67f7d7" },
  { key: /train$|travel|transit/, color: "#c2a6ff" },
  { key: /^stream|podcast|radio/, color: "#ff92bf" },
  { key: /animat|cartoon|comic/, color: "#b7e58c" },
];

const projectKey = (name: string) => name.trim().toLowerCase().replace(/[\s._-]+/g, "");

export function cartridgeStyle(projectName: string): { color: string; art: number } {
  const key = projectKey(projectName);
  const known = cases.findIndex(({ key: pattern }) => pattern.test(key));
  if (known >= 0) return { color: cases[known].color, art: known };
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619) >>> 0;
  const slot = hash % cases.length;
  return { color: cases[slot].color, art: cases.length + slot };
}

const palettes = [
  ["#0b1743", "#1d3a7d", "#2c539a", "#558ffe", "#80ceff", "#e1fbff"],
  ["#8c303f", "#e36540", "#ffa354", "#ba4c35", "#ffbb53", "#fff5af"],
  ["#072340", "#09435b", "#086876", "#17918d", "#61d8b9", "#c6ffdf"],
  ["#201b56", "#44347e", "#8459ae", "#a777d5", "#d7adff", "#fff0d4"],
  ["#300d39", "#5d174e", "#95205c", "#e2488b", "#ff86b7", "#ffe2c9"],
  ["#0f2f2e", "#164e45", "#267159", "#56aa61", "#a1dd73", "#e8ffa9"],
];

// Keep the original pixel-aligned rectangles. Chromium antialiases compound paths at
// fractional scales. Shapes hidden by later layers can be dropped before rendering.
function drawLabel(index: number) {
  const [sky, haze, far, mid, bright, light] = palettes[index % palettes.length];
  const ink = "#091226", gold = "#ffcc66";
  const boxes: ReactElement[] = [];
  const top = new Uint16Array(96 * 40);
  function box(x: number, y: number, w: number, h: number, color: string) {
    const id = boxes.length;
    for (let row = Math.max(y, 0); row < Math.min(y + h, 40); row++) {
      top.fill(id, row * 96 + Math.max(x, 0), row * 96 + Math.min(x + w, 96));
    }
    boxes.push(<rect key={id} x={x} y={y} width={w} height={h} fill={color} />);
  }
  const pixel = (x: number, y: number, color: string) => box(x, y, 2, 2, color);
  function spark(x: number, y: number, color = light) {
    box(x - 2, y, 5, 1, color);
    box(x, y - 2, 1, 5, color);
  }
  function ball(x: number, y: number, r: number, color: string) {
    for (let j = -r; j < r; j += 2) {
      const k = Math.round(Math.sqrt(r * r - (j + 1) ** 2));
      box(x - k, y + j, 2 * k, 2, color);
    }
  }
  function panel(x: number, y: number, w: number, h: number, color: string, inset = 2) {
    box(x + inset, y, w - 2 * inset, h, color);
    box(x, y + inset, w, h - 2 * inset, color);
  }
  function hill(x: number, y: number, n: number, color: string) {
    for (let i = 0; i < n; i++) box(x - 3 * i, y + 2 * i, 4 + 6 * i, 2, color);
  }
  function ridge(points: [number, number][], color: string) {
    for (const [x, y] of points) hill(x, y, Math.ceil((40 - y) / 2), color);
  }
  box(0, 0, 96, 40, sky);
  box(0, 11, 96, 29, haze);
  box(0, 23, 96, 17, far);
  if (index !== 1) {
    for (const [x, y] of [[5, 8], [27, 5], [38, 6], [60, 3], [88, 12], [20, 16], [73, 5], [4, 20], [68, 17], [93, 3]])
      box(x, y, 1, 1, light);
    spark(14, 6);
    spark(84, 18);
  }
  switch (index) {
    case 0: {
      for (let i = 0; i < 13; i++) {
        const y = 20 + (i * 7) % 12;
        box(i * 8, y, 7, 40 - y, sky);
        box(i * 8 + 1, y + 2, 3, 2, mid);
      }
      box(47, 5, 3, 7, ink);
      box(47, 5, 1, 7, bright);
      panel(45, 1, 7, 6, ink, 1);
      box(46, 2, 5, 4, gold);
      panel(31, 33, 34, 12, ink, 4);
      box(35, 36, 26, 4, mid);
      box(41, 35, 14, 5, bright);
      panel(24, 16, 48, 12, ink);
      panel(26, 18, 44, 8, mid);
      panel(29, 9, 38, 25, ink, 4);
      panel(31, 11, 34, 21, bright, 3);
      box(35, 11, 26, 2, light);
      box(35, 30, 26, 2, mid);
      panel(34, 15, 28, 14, ink);
      for (const x of [39, 53]) {
        box(x, 18, 4, 5, "#54ffef");
        pixel(x, 18, light);
      }
      box(45, 24, 6, 2, light);
      pixel(43, 23, light);
      pixel(51, 23, light);
      spark(77, 11, gold);
      spark(18, 20);
      break;
    }
    case 1: {
      box(0, 5, 96, 7, "#bc4240");
      box(0, 17, 96, 6, "#f57a42");
      ball(58, 18, 13, light);
      box(44, 19, 32, 2, bright);
      box(46, 24, 28, 2, bright);
      box(12, 8, 15, 2, bright);
      box(24, 6, 11, 2, bright);
      box(65, 12, 19, 2, bright);
      ridge([[6, 18], [21, 13], [42, 20], [78, 14], [88, 19]], mid);
      ridge([[6, 20], [31, 10], [69, 21], [84, 12]], "#64273a");
      hill(31, 10, 3, light);
      hill(34, 14, 2, bright);
      hill(84, 12, 2, bright);
      box(0, 31, 96, 9, "#ec7840");
      for (let j = 0; j < 5; j++)
        box(51 + (j * 9) % 7, 31 + j * 2, 13 - j, 1, light);
      ridge([[7, 23], [24, 28], [36, 35], [80, 27], [91, 21]], ink);
      for (const x of [0, 89]) {
        box(x, 0, 7, 40, ink);
        for (let y = 2; y < 40; y += 6)
          box(x + 2, y, 3, 3, bright);
      }
      break;
    }
    case 2: {
      ball(76, 11, 7, light);
      ball(79, 9, 6, sky);
      spark(22, 11, gold);
      spark(57, 4, gold);
      for (const x of [1, 9, 19, 29, 67, 76, 86, 93]) {
        const y = 18 + x % 9;
        panel(x - 4, y, 10, 23, sky, 3);
        box(x - 3, y + 4, 2, 4, mid);
      }
      box(0, 36, 96, 4, ink);
      box(22, 15, 52, 21, ink);
      box(25, 19, 46, 15, haze);
      for (let i = 0; i < 6; i++)
        box(45 - 5 * i, 4 + i * 2, 6 + i * 10, 2, bright);
      for (let i = 0; i < 4; i++)
        box(45 - 5 * i, 7 + i * 2, 6 + i * 10, 2, haze);
      box(19, 15, 58, 2, light);
      box(21, 17, 54, 2, mid);
      box(24, 18, 48, 1, gold);
      box(46, 9, 4, 4, gold);
      box(47, 8, 2, 6, gold);
      for (const x of [25, 32, 39, 53, 60, 67]) {
        box(x - 1, 19, 6, 2, light);
        box(x, 21, 4, 11, bright);
        box(x, 21, 1, 11, light);
        box(x + 3, 21, 1, 11, mid);
        box(x - 1, 32, 6, 2, light);
      }
      box(45, 23, 6, 11, ink);
      box(46, 25, 4, 9, gold);
      box(48, 25, 1, 9, "#a56432");
      for (let i = 0; i < 3; i++)
        box(22 - i * 3, 34 + i * 2, 52 + i * 6, 2, [bright, mid, haze][i]);
      break;
    }
    case 3: {
      ball(75, 10, 7, "#ffdeb3");
      ridge([[2, 20], [20, 16], [64, 22], [91, 15]], "#574381");
      ridge([[2, 26], [79, 24], [95, 19]], "#322964");
      box(0, 28, 96, 12, ink);
      box(0, 28, 96, 2, bright);
      for (let x = 2; x < 96; x += 19) {
        panel(x, 32, 14, 13, far, 3);
        box(x + 2, 36, 10, 4, haze);
      }
      for (const x of [3, 20]) {
        box(x, 16, 15, 9, ink);
        box(x, 16, 15, 2, bright);
        for (let k = 0; k < 3; k++)
          box(x + 2 + k * 4, 19, 2, 3, gold);
      }
      box(36, 13, 15, 12, ink);
      box(34, 11, 18, 3, bright);
      box(39, 15, 7, 5, gold);
      panel(48, 16, 23, 10, ink);
      box(51, 17, 17, 2, mid);
      box(61, 11, 5, 6, ink);
      box(59, 10, 9, 2, bright);
      box(36, 23, 37, 3, ink);
      pixel(70, 20, gold);
      for (const x of [7, 15, 24, 32, 42, 53, 62, 68]) {
        ball(x, 26, 3, sky);
        pixel(x - 1, 25, bright);
      }
      for (const [x, y, w] of [[59, 6, 7], [52, 4, 9], [43, 2, 11], [29, 1, 12]])
        panel(x, y, w, 4, light, 1);
      break;
    }
    case 4: {
      for (let k = 0; k < 2; k++)
        [1, 3, 5, 8, 4, 6, 2, 4, 2].forEach((v, i) => box(k ? 91 - i * 3 : 3 + i * 3, 22 - v, 2, v * 2, i % 3 === 1 ? bright : mid));
      box(46, 30, 4, 9, bright);
      box(39, 37, 18, 3, bright);
      box(34, 17, 3, 10, light);
      box(59, 17, 3, 10, light);
      box(36, 26, 4, 4, bright);
      box(56, 26, 4, 4, bright);
      box(39, 30, 18, 3, bright);
      panel(38, 3, 20, 25, ink, 5);
      panel(40, 5, 16, 21, bright, 4);
      box(43, 6, 10, 2, light);
      for (let y = 10; y <= 18; y += 4) {
        box(40, y, 5, 2, sky);
        box(51, y, 5, 2, sky);
      }
      box(43, 23, 10, 2, mid);
      spark(67, 9);
      spark(29, 12);
      break;
    }
    case 5: {
      for (let i = 0; i < 6; i++) {
        box(0, 25 + i * 3, 96, 1, mid);
        box(i * 19, 27, 6, 1, bright);
      }
      for (let i = 0; i < 5; i++) {
        box(46 - i * 2, 9 - i * 2, 3, 2, light);
        box(49 + i * 2, 9 - i * 2, 3, 2, light);
      }
      box(30, 36, 9, 4, ink);
      box(57, 36, 9, 4, ink);
      panel(23, 8, 50, 29, ink, 4);
      panel(25, 10, 46, 25, bright, 3);
      panel(28, 12, 32, 21, sky, 3);
      panel(30, 14, 28, 17, "#225850", 3);
      for (let i = 0; i < 4; i++)
        box(31, 16 + i * 4, 26, 1, "#337659");
      const heart = ["0110110", "1111111", "1111111", "0111110", "0011100", "0001000"];
      heart.forEach((row, y) => [...row].forEach((v, x) => {
        if (v === "1") pixel(37 + x * 2, 17 + 2 * y, light);
      }));
      for (let y = 14; y <= 21; y += 7) {
        box(63, y, 5, 5, ink);
        pixel(64, y + 1, light);
      }
      for (let y = 28; y <= 32; y += 2)
        box(63, y, 5, 1, sky);
      spark(78, 9, gold);
      spark(16, 19);
      break;
    }
    default: {
      // A project folder with a file and a clasp, against the same night sky.
      panel(25, 8, 21, 18, ink);
      panel(23, 12, 50, 22, ink);
      box(27, 10, 16, 6, mid);
      box(25, 14, 46, 16, mid);
      box(33, 12, 30, 15, light);
      box(37, 15, 18, 2, far);
      panel(25, 19, 46, 13, bright);
      box(27, 19, 42, 2, light);
      box(43, 23, 10, 4, ink);
      box(45, 24, 6, 2, gold);
      spark(78, 9, light);
      spark(16, 24, light);
    }
  }

  const visible = new Set(top);
  return boxes.filter((_, id) => visible.has(id));
}

const labels = Array.from({ length: cases.length * 2 }, (_, i) => drawLabel(i));

interface LabelProps {
  art: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export function LabelArt({ art, x, y, width, height }: LabelProps) {
  return (
    <svg x={x} y={y} width={width ?? "100%"} height={height ?? "100%"} viewBox="0 0 96 40"
      preserveAspectRatio="none" shapeRendering="crispEdges" aria-hidden="true">
      {labels[art] ?? labels[cases.length]}
    </svg>
  );
}

// Leave a little breathing room for the heavier type on a narrow case.
// Iterate by code point so a name cut at an emoji stays valid.
function labelName(name: string): string {
  const title = name.trim() || "Untitled";
  if (measure(title, 18) <= 132) return title;
  let prefix = "";
  for (const char of title) {
    if (measure(prefix + char + "…", 18) > 124) break;
    prefix += char;
  }
  return prefix.trimEnd() + "…";
}

interface CartridgeProps {
  name: string;
  count: number;
  selected: boolean;
  color: string;
  art: number;
}

export function CartridgeArt({ name, count, selected, color, art }: CartridgeProps) {
  const gradient = useId();
  const title = labelName(name);
  const sessions = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  // Preserve the mockup's scale for 0–12 sessions, then taper off to a fixed shelf height.
  const units = sessions <= 12 ? sessions : Math.min(18, 12 + Math.log2(sessions - 11));
  const h = 136 + Math.round(units * 2.65);
  const y = 35 + Math.floor((units - 3) * 1.55);
  const labelHeight = h - y - 12;
  const quantity = `${formatCompact(sessions)} ${sessions === 1 ? "session" : "sessions"}`;

  return (
    <svg viewBox={`0 0 164 ${h + 15}`} aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x2=".6" y2="1">
          <stop stopColor={selected ? "#15535a" : "#20385b"} />
          <stop offset="1" stopColor={selected ? "#0c3643" : "#111f3b"} />
        </linearGradient>
      </defs>
      <path d="M4 14L23 4H155L138 14Z" fill={selected ? "#5ac8b5" : "#49628b"} stroke={color} strokeWidth="1.2" />
      <path d={`M138 14L155 4V${h - 12}L138 ${h}Z`} fill={selected ? "#10464b" : "#152d51"} stroke={color} strokeWidth="1.2" />
      <rect x="4" y="14" width="134" height={h - 14} rx="5" fill={`url(#${gradient})`} stroke={color} strokeWidth={selected ? 2.8 : 1.4} />
      <path d="M15 21H127 M15 25H127 M15 29H127" stroke={color} opacity=".55" strokeWidth="1.5" />
      <path transform={`translate(143 ${h - 38})`} d="M0 0l8 -4 M0 5l8 -4 M0 10l8 -4 M0 15l8 -4 M0 20l8 -4" stroke="#061426" strokeWidth="2" />
      <rect x="13" y={y} width="116" height={labelHeight} rx="3" fill="#0c1931" stroke={color} strokeWidth="1.1" />
      <LabelArt art={art} x={15} y={y + 2} width={112} height={labelHeight - 46} />
      <text x="71" y={h - 37} textAnchor="middle" fontFamily="Geist, Segoe UI, sans-serif" fontSize="17"
        className="title" fontWeight="635" fill="#f2f8ff" textLength={measure(title, 18) > 104 ? 104 : undefined}
        lengthAdjust="spacingAndGlyphs">{title}</text>
      <text x="71" y={h - 19} textAnchor="middle" className="count" fontSize="13" fontFamily="JetBrains Mono, monospace"
        textLength={quantity.length > 12 ? 104 : undefined} lengthAdjust="spacingAndGlyphs" fill={color}>{quantity}</text>
      {[0, 1, 2, 3, 4, 5, 6].map((k) => <rect key={k} x={39 + 10 * k} y={h - 7} width="6" height="6" rx=".7" fill="#e1b876" />)}
      {selected && <>
        <path d="M60 4H84L72 12Z" fill="#d6fff7" />
        <path d={`M5 ${h + 5}H137`} stroke={color} strokeWidth="3" />
      </>}
    </svg>
  );
}

// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../api", () => ({ api: { openUrl: vi.fn() } }));
import { Markdown, withLinks } from "./Markdown";

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />).replace(/^<div class="reading">|<\/div>$/g, "");

describe("Markdown", () => {
  it("shows a reply as paragraphs, lists and code", () => {
    expect(html("Done:\n\n- one **bold** thing\n- `two`\n  - deeper\n\nBye")).toBe(
      '<p class="whitespace-pre-wrap">Done:</p><ul><li>one <b>bold</b> thing</li><li><code>two</code><ul><li>deeper</li></ul></li></ul><p class="whitespace-pre-wrap">Bye</p>'
    );
    expect(html("1. a\n2. b\n\n```ts\nif (a < b) { *x* }\n```")).toBe('<ol start="1"><li>a</li><li>b</li></ol><pre><code>if (a &lt; b) { *x* }</code></pre>');
    // Text that runs on under an item starts where the item does, however wide its number is.
    for (const list of ["1. a\n   b", "10. a\n    b", "-   a\n    b", "- a\nb"]) expect(html(list)).toContain('a<p class="whitespace-pre-wrap">b</p>');
    expect(html("## Plan\n| a | b |\n|---|--:|\n| 1 | 2 |")).toContain("<h2>Plan</h2><div class=\"overflow-x-auto\"><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table></div>");
  });

  it("never lets HTML or a script address through", () => {
    expect(html("<img src=x onerror=alert(1)>")).toBe('<p class="whitespace-pre-wrap">&lt;img src=x onerror=alert(1)&gt;</p>');
    expect(html("[run](javascript:alert(1))")).not.toContain("<a");
    expect(html("see https://example.com/a_b_c.")).toContain('<a href="https://example.com/a_b_c" title="https://example.com/a_b_c">https://example.com/a_b_c</a>.');
  });

  it("keeps an address with brackets whole", () => {
    expect(html("[x](https://e.org/Foo_(bar)) and (see https://e.org/a_(b)_c).")).toBe(
      '<p class="whitespace-pre-wrap"><a href="https://e.org/Foo_(bar)" title="https://e.org/Foo_(bar)">x</a> and (see <a href="https://e.org/a_(b)_c" title="https://e.org/a_(b)_c">https://e.org/a_(b)_c</a>).</p>'
    );
    expect(html("[x](https://e.org/a \"A title\") and https://e.org/b(c")).toContain('href="https://e.org/a" title="https://e.org/a">x</a> and <a href="https://e.org/b"');
  });

  it("makes links in your own words and changes nothing else", () => {
    const typed = "Fix __init__ first.\n  See https://demo.dev/a_(b)_c, then (https://demo.dev/x).";
    const out = renderToStaticMarkup(<p>{withLinks(typed)}</p>);
    expect(out.replace(/<[^>]+>/g, "")).toBe(typed);
    expect([...out.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(["https://demo.dev/a_(b)_c", "https://demo.dev/x"]);
  });

  it("leaves snake_case, sums and unfinished marks alone", () => {
    expect(html("search_sessions and 2 * 3 * 4 and **open")).toBe('<p class="whitespace-pre-wrap">search_sessions and 2 * 3 * 4 and **open</p>');
  });

  it("keeps a note's fields apart from its text, and ends on any input", () => {
    expect(html("---\nname: x\n---\nHello")).toBe('<p class="whitespace-pre-wrap text-muted">name: x</p><p class="whitespace-pre-wrap">Hello</p>');
    for (const fields of ["# made by hand\ntitle: x", '"title": x', "größe: 1"]) expect(html(`---\n${fields}\n---\nBody`)).toMatch(/^<p class="whitespace-pre-wrap text-muted">/);
    expect(html("---\n## Plan\n---\nBye")).toBe('<hr/><h2>Plan</h2><hr/><p class="whitespace-pre-wrap">Bye</p>');
    for (const odd of ["", "---", "```", "- ", "-", ">", "|", "| a |\n|---|", "1.", "#", "- a\n\n\n- b", "  - x\n- y", "* * *"]) expect(typeof html(odd)).toBe("string");
  });
});

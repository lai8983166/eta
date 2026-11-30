/**
 * Markdown as Telegram's HTML: what each kind of mark becomes, that `& < >` are escaped everywhere,
 * that a mark with no partner stays as the characters it was written with, and that a long text is
 * cut into pieces that each fit and whose tags pair up.
 */
import { describe, expect, it } from "vitest";
import {
  escapeMarkdown,
  markdownPieces,
  toTelegramHtml,
} from "../src/channels/telegram-markdown";

describe("toTelegramHtml", () => {
  const cases: [string, string, string][] = [
    ["bold", "a **b** c", "a <b>b</b> c"],
    ["italic with stars", "a *b* c", "a <i>b</i> c"],
    ["italic with underscores", "a _b_ c", "a <i>b</i> c"],
    ["bold and italic", "***b***", "<b><i>b</i></b>"],
    ["strike", "a ~~b~~ c", "a <s>b</s> c"],
    ["inline code", "a `x<y` c", "a <code>x&lt;y</code> c"],
    [
      "fenced code with a language",
      "```ts\nlet a = 1 < 2 && 3;\n```",
      '<pre><code class="language-ts">let a = 1 &lt; 2 &amp;&amp; 3;</code></pre>',
    ],
    ["fenced code with none", "```\n<b>\n```", "<pre>&lt;b&gt;</pre>"],
    [
      "link",
      '[a](https://x.com/?a=1&b="2")',
      '<a href="https://x.com/?a=1&amp;b=&quot;2&quot;">a</a>',
    ],
    ["link to a script is text", "[a](javascript:x)", "[a](javascript:x)"],
    [
      "quote",
      "> one\n> two **b**",
      "<blockquote>one\ntwo <b>b</b></blockquote>",
    ],
    ["heading is a bold line", "## Goal\ntext", "<b>Goal</b>\ntext"],
    [
      "table in a code block",
      "| a | b |\n|---|---|\n| 1 | 2 |",
      "<pre>| a | b |\n|---|---|\n| 1 | 2 |</pre>",
    ],
    [
      "list keeps its characters",
      "- one\n- **two**\n1. three",
      "- one\n- <b>two</b>\n1. three",
    ],
    [
      "a word with underscores",
      "snake_case_name and a*b",
      "snake_case_name and a*b",
    ],
    ["escapes in plain text", "1 < 2 && 3 > 2", "1 &lt; 2 &amp;&amp; 3 &gt; 2"],
    ["a backslash escape", "a \\*b\\* c", "a *b* c"],
    [
      "what has no style stays",
      "![img](x.png) <b>raw</b>",
      "![img](x.png) &lt;b&gt;raw&lt;/b&gt;",
    ],
  ];
  it.each(cases)("%s", (_name, markdown, html) => {
    expect(toTelegramHtml(markdown)).toBe(html);
  });

  it("leaves a mark with no partner as the characters it was written with", () => {
    for (const text of [
      "**unclosed",
      "a `tick",
      "a ```x",
      "* alone",
      "~~ no end",
      "[a](https://x.com",
    ]) {
      const html = toTelegramHtml(text);
      expect(html.replaceAll(/&(amp|lt|gt);/g, "")).not.toMatch(/<\/?[a-z]/);
    }
    expect(toTelegramHtml("**unclosed and `tick")).toBe("**unclosed and `tick");
  });

  it("closes a code block it opened, even when the fence is never closed", () => {
    expect(toTelegramHtml("```js\nlet a;")).toBe(
      '<pre><code class="language-js">let a;</code></pre>',
    );
  });

  it("escapes a name as text", () => {
    expect(toTelegramHtml(escapeMarkdown("R&D *bot* <x>：\n"))).toBe(
      "R&amp;D *bot* &lt;x&gt;：\n",
    );
  });
});

describe("markdownPieces", () => {
  const pairs = (html: string, tag: string): boolean =>
    (html.match(new RegExp(`<${tag}[ >]`, "g"))?.length ?? 0) ===
    (html.match(new RegExp(`</${tag}>`, "g"))?.length ?? 0);

  it("gives a short text as one piece with its lead", () => {
    expect(markdownPieces("hello", "Ada：\n", 4096)).toEqual(["Ada：\nhello"]);
    expect(markdownPieces("  \n ", "", 4096)).toEqual([]);
  });

  it("cuts a long text at line breaks, each piece within the limit once converted", () => {
    const text = Array.from(
      { length: 800 },
      (_, i) => `**row** <${i}> & x`,
    ).join("\n");
    const pieces = markdownPieces(text, "Ada：\n", 4096);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      const html = toTelegramHtml(piece);
      expect(html.length).toBeLessThanOrEqual(4096);
      expect(html.startsWith("Ada：\n")).toBe(true);
      expect(pairs(html, "b")).toBe(true);
    }
  });

  it("closes a code block where it is cut and opens it again in the next piece", () => {
    const code = Array.from({ length: 900 }, (_, i) => `line <${i}>`).join(
      "\n",
    );
    const pieces = markdownPieces(`\`\`\`js\n${code}\n\`\`\`\nend`, "", 4096);
    expect(pieces.length).toBeGreaterThan(2);
    for (const piece of pieces) {
      const html = toTelegramHtml(piece);
      expect(html.length).toBeLessThanOrEqual(4096);
      expect(pairs(html, "pre")).toBe(true);
      expect(pairs(html, "code")).toBe(true);
    }
    expect(
      toTelegramHtml(pieces[1]!).startsWith('<pre><code class="language-js">'),
    ).toBe(true);
    const all = pieces.map(toTelegramHtml).join("\n");
    for (const i of [0, 450, 899]) expect(all).toContain(`line &lt;${i}&gt;`);
    expect(pieces.at(-1)).toContain("end");
  });

  it("cuts a line that is too long on its own, counting what escaping adds", () => {
    const pieces = markdownPieces("&".repeat(3000), "", 4096);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((piece) => toTelegramHtml(piece).length <= 4096)).toBe(
      true,
    );
    expect(pieces.join("")).toBe("&".repeat(3000));
  });
});

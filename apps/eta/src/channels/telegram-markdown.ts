/**
 * Markdown as Telegram shows it. An agent writes general Markdown, which Telegram does not read;
 * what it does read is a small dialect of HTML (`parse_mode: "HTML"`). This file turns the one
 * into the other, and cuts a long text into messages that each fit, tags and all.
 *
 * What has a style: **bold**, *italic* and _italic_ (not inside a word: `snake_case` stays), ~~strike~~,
 * `code`, fenced code, [links](https://…) (http, https, mailto, tg), > quotes, # headings (one
 * line of bold), and tables (kept as they were, in a code block). Lists keep their own characters.
 * Anything else (images, footnotes, HTML, raw URLs in angle brackets, indented code, rules,
 * nesting a code block inside a quote) is sent as the characters it was written with, with `& < >`
 * escaped. A mark with no partner (a lone `**`, an unclosed ```) is a plain character.
 *
 * The converter reads a line at a time: a mark does not reach across a line break, except inside a
 * fenced code block and a quote's own lines.
 */

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
};
const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const HEADING = /^ {0,3}#{1,6}[ \t](.*)$/;
const QUOTE = /^ {0,3}> ?/;
const LIST = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t])(.*)$/;
const TABLE_CELL = /^:?-+:?$/;
const LINK_URL = /^(?:https?:\/\/|mailto:|tg:\/\/)\S+$/i;
const LANGUAGE = /^[\w+#.-]{1,30}$/;

const escapeHtml = (text: string): string =>
  text.replaceAll(/[&<>]/g, (char) => HTML_ESCAPES[char]!);
const escapeAttribute = (text: string): string =>
  escapeHtml(text).replaceAll('"', "&quot;");

/**
 * A name as Markdown text that reads as itself: every character that could start a mark or a block
 * has a backslash before it.
 */
export function escapeMarkdown(text: string): string {
  return text.replaceAll(/[\\`*_~[\]#+\-.!>|]/g, "\\$&");
}

interface Marks {
  b?: boolean;
  i?: boolean;
  s?: boolean;
  a?: boolean;
}

const runAt = (text: string, at: number, char: string): number => {
  let end = at;
  while (text[end] === char) end++;
  return end - at;
};
const isSpace = (char: string | undefined): boolean =>
  char !== undefined && /\s/.test(char);
const isWordChar = (char: string | undefined): boolean =>
  char !== undefined && /[\p{L}\p{N}]/u.test(char);

/** Where a code span's closing backticks (a run of just `run`) start, or -1. */
function codeEnd(text: string, from: number, run: number): number {
  let at = from;
  for (;;) {
    const found = text.indexOf("`", at);
    if (found < 0) return -1;
    const length = runAt(text, found, "`");
    if (length === run && found > from) return found;
    at = found + length;
  }
}

/** Where the mark of `size` characters that closes the one opened before `from` starts, or -1. */
function closerOf(
  text: string,
  from: number,
  char: string,
  size: number,
): number {
  let at = from;
  while (at < text.length) {
    const here = text[at]!;
    if (here === "\\") {
      at += 2;
      continue;
    }
    if (here === "`") {
      const run = runAt(text, at, "`");
      const end = codeEnd(text, at + run, run);
      at = end < 0 ? at + run : end + run;
      continue;
    }
    if (here === char) {
      const run = runAt(text, at, char);
      const fits = size === 1 ? run === 1 : run >= size;
      const start = at + run - size;
      if (
        fits &&
        at > from &&
        !isSpace(text[at - 1]) &&
        (char !== "_" || !isWordChar(text[at + run]))
      )
        return start;
      at += run;
      continue;
    }
    at++;
  }
  return -1;
}

/** A link at `at` (which holds "["): the HTML and where it ends, or undefined. */
function linkAt(
  text: string,
  at: number,
  marks: Marks,
): { html: string; end: number } | undefined {
  let depth = 1;
  let close = at + 1;
  for (; close < text.length; close++) {
    const char = text[close]!;
    if (char === "\\") close++;
    else if (char === "[") depth++;
    else if (char === "]" && --depth === 0) break;
  }
  if (depth !== 0 || text[close + 1] !== "(" || close === at + 1)
    return undefined;
  let level = 1;
  let end = close + 2;
  for (; end < text.length; end++) {
    const char = text[end]!;
    if (char === "\\") end++;
    else if (char === "(") level++;
    else if (char === ")" && --level === 0) break;
  }
  if (level !== 0) return undefined;
  const target = text
    .slice(close + 2, end)
    .trim()
    .split(/\s+/)[0]!
    .replace(/^<(.*)>$/, "$1");
  if (!LINK_URL.test(target)) return undefined;
  const label = inline(text.slice(at + 1, close), { ...marks, a: true });
  return {
    html: `<a href="${escapeAttribute(target)}">${label}</a>`,
    end: end + 1,
  };
}

/** One line's words: marks turned into tags, everything else escaped. */
function inline(text: string, marks: Marks = {}): string {
  let html = "";
  let at = 0;
  while (at < text.length) {
    const char = text[at]!;
    if (char === "\\" && PUNCTUATION.test(text[at + 1] ?? "")) {
      html += escapeHtml(text[at + 1]!);
      at += 2;
      continue;
    }
    if (char === "`") {
      const run = runAt(text, at, "`");
      const end = codeEnd(text, at + run, run);
      if (end >= 0) {
        html += `<code>${escapeHtml(text.slice(at + run, end))}</code>`;
        at = end + run;
      } else {
        html += "`".repeat(run);
        at += run;
      }
      continue;
    }
    if (char === "[" && marks.a !== true) {
      const link = linkAt(text, at, marks);
      if (link !== undefined) {
        html += link.html;
        at = link.end;
        continue;
      }
    }
    if (char === "*" || char === "_" || char === "~") {
      const run = runAt(text, at, char);
      const size = char === "~" ? (run === 2 ? 2 : 0) : Math.min(run, 3);
      const next = text[at + size];
      const opens =
        size > 0 &&
        next !== undefined &&
        !isSpace(next) &&
        (char !== "_" || !isWordChar(text[at - 1]));
      const close = opens ? closerOf(text, at + size, char, size) : -1;
      if (close < 0) {
        html += char.repeat(run);
        at += run;
        continue;
      }
      const tags =
        char === "~"
          ? ["s"]
          : size === 3
            ? ["b", "i"]
            : size === 2
              ? ["b"]
              : ["i"];
      const inner = { ...marks };
      for (const tag of tags) inner[tag as keyof Marks] = true;
      let body = inline(text.slice(at + size, close), inner);
      for (const tag of [...tags].reverse())
        if (marks[tag as keyof Marks] !== true)
          body = `<${tag}>${body}</${tag}>`;
      html += body;
      at = close + size;
      continue;
    }
    html += escapeHtml(char);
    at++;
  }
  return html;
}

const closesFence = (line: string, marker: string): boolean => {
  const trimmed = line.trim();
  return (
    trimmed.length >= marker.length &&
    trimmed === marker[0]!.repeat(trimmed.length)
  );
};

const codeBlock = (code: string, language: string): string =>
  LANGUAGE.test(language)
    ? `<pre><code class="language-${language}">${escapeHtml(code)}</code></pre>`
    : `<pre>${escapeHtml(code)}</pre>`;

interface Chunk {
  html: string;
  /** A block (code, quote) ends its own line, so no line break is put after it. */
  block: boolean;
}

/** A line of three or more backticks or tildes that opens a fenced block (the line's other words are its info). */
function fenceOf(line: string): Fence | undefined {
  const text = line.replace(/^ {0,3}/, "");
  const mark = text[0];
  if (mark !== "`" && mark !== "~") return undefined;
  const run = runAt(text, 0, mark);
  const info = text.slice(run);
  if (run < 3 || (mark === "`" && info.includes("`"))) return undefined;
  return { marker: mark.repeat(run), language: info.trim().split(/\s/)[0]! };
}

/** Whether a line is the dashes under a table's header: cells of `---`, with colons for alignment. */
function isTableRule(line: string): boolean {
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");
  return cells.every((cell) => TABLE_CELL.test(cell.trim()));
}

function lineOf(line: string): string {
  const heading = HEADING.exec(line);
  if (heading !== null) {
    const words = heading[1]!.trim().replace(/[ \t]+#+$/, "");
    return `<b>${inline(words, { b: true })}</b>`;
  }
  const item = LIST.exec(line);
  if (item !== null) return `${item[1]}${item[2]}${item[3]}${inline(item[4]!)}`;
  return inline(line);
}

/** Markdown as Telegram's HTML. Never throws: what has no style is text. */
export function toTelegramHtml(markdown: string): string {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const chunks: Chunk[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at]!;
    const fence = fenceOf(line);
    if (fence !== undefined) {
      const code: string[] = [];
      at++;
      while (at < lines.length && !closesFence(lines[at]!, fence.marker))
        code.push(lines[at++]!);
      at++;
      if (code.length > 0)
        chunks.push({
          html: codeBlock(code.join("\n"), fence.language),
          block: true,
        });
      continue;
    }
    if (line.includes("|") && isTableRule(lines[at + 1] ?? "x")) {
      const rows: string[] = [];
      while (at < lines.length && lines[at]!.includes("|"))
        rows.push(lines[at++]!);
      chunks.push({
        html: `<pre>${escapeHtml(rows.join("\n"))}</pre>`,
        block: true,
      });
      continue;
    }
    if (QUOTE.test(line)) {
      const rows: string[] = [];
      while (at < lines.length && QUOTE.test(lines[at]!))
        rows.push(inline(lines[at++]!.replace(QUOTE, "")));
      chunks.push({
        html: `<blockquote>${rows.join("\n")}</blockquote>`,
        block: true,
      });
      continue;
    }
    chunks.push({ html: lineOf(line), block: false });
    at++;
  }
  return chunks.reduce(
    (html, chunk, index) =>
      index === 0
        ? chunk.html
        : html + (chunks[index - 1]!.block ? "" : "\n") + chunk.html,
    "",
  );
}

/** What a fence line opened: the marker and the language word, to open the next piece the same way. */
interface Fence {
  marker: string;
  language: string;
}

const afterLine = (
  fence: Fence | undefined,
  line: string,
): Fence | undefined => {
  if (fence !== undefined)
    return closesFence(line, fence.marker) ? undefined : fence;
  return fenceOf(line);
};

/**
 * Markdown cut into pieces, each of which, with `lead` (Markdown) before it, becomes HTML of at
 * most `max` characters. A piece ends at a line break; a line longer than that is cut where it
 * must be (never between the two halves of a character outside the basic plane). A cut inside a
 * fenced code block closes the fence there and opens it again in the next piece, so every piece
 * converts to tags that pair up. Text of nothing but space has no pieces.
 */
export function markdownPieces(
  markdown: string,
  lead: string,
  max: number,
): string[] {
  const pieces: string[] = [];
  const lines = markdown.trim().split("\n");
  const fits = (source: string): boolean =>
    toTelegramHtml(source).length <= max;
  const closing = (fence: Fence | undefined): string =>
    fence === undefined ? "" : `\n${fence.marker}`;
  let piece: string[] = [];
  let fence: Fence | undefined;
  // Whether the piece holds more than the line that opened its fence again.
  let filled = false;
  const flush = (): void => {
    if (filled) pieces.push(lead + piece.join("\n").trimEnd() + closing(fence));
    piece = fence === undefined ? [] : [fence.marker + fence.language];
    filled = false;
  };
  let at = 0;
  let line = lines[at]!;
  while (at < lines.length) {
    if (!filled && fence === undefined && line.trim() === "") {
      line = lines[++at] ?? "";
      continue;
    }
    const after = afterLine(fence, line);
    if (fits(lead + [...piece, line].join("\n") + closing(after))) {
      piece.push(line);
      filled = true;
      fence = after;
      line = lines[++at] ?? "";
      continue;
    }
    if (filled) {
      flush();
      continue;
    }
    // The line alone is too long: the most of it that fits.
    let low = 1;
    let high = line.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (
        fits(
          lead + [...piece, line.slice(0, middle)].join("\n") + closing(fence),
        )
      )
        low = middle;
      else high = middle - 1;
    }
    const cut =
      /[\uD800-\uDBFF]/.test(line[low - 1]!) && low > 1 ? low - 1 : low;
    piece.push(line.slice(0, cut));
    filled = true;
    flush();
    line = line.slice(cut);
  }
  flush();
  return pieces;
}

/**
 * Check that a compiled host reads a web page: `eta-host web-fetch` (`src/web/command.ts`) on an
 * HTML page this script serves on loopback, which has to come back as its main text. A page's
 * text is extracted in a worker thread that a compiled host carries as an entry of its own
 * (`embed.ts`); a build without it fetched plain text and failed every HTML page, which nothing
 * run from source could see (0.5.0).
 *
 *   bun run --cwd apps/eta check:web-fetch <eta-host>   (an absolute path, or one from apps/eta)
 *
 * Exits non-zero, with what the host printed, when the text is not there.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";

const binary = process.argv[2];
if (binary === undefined) {
  console.error("Usage: bun apps/eta/scripts/check-web-fetch.ts <eta-host>");
  process.exit(2);
}

/** In the article, so only an extraction that found it prints it. */
const SENTENCE =
  "The harbour master counted the boats at dawn and wrote the numbers in a ledger.";
const PAGE = `<!doctype html><html><head><title>Harbour notes</title></head><body>
<nav><a href="/">Home</a> <a href="/about">About</a></nav>
<main><article><h1>Harbour notes</h1>
<p>${SENTENCE}</p>
<p>Each boat was tied with a rope of a different colour, and the ledger was kept under the window.</p>
</article></main>
<footer>Footer of the fixture site</footer></body></html>`;

const site = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () =>
    new Response(PAGE, {
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
});
// A home of its own: the command starts no host, but nothing should reach the runner's either.
const home = mkdtempSync(join(tmpdir(), "eta-web-fetch-"));
try {
  const run = Bun.spawn(
    [resolve(binary), "web-fetch", `http://127.0.0.1:${site.port}/notes`],
    {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const timer = setTimeout(() => run.kill(), 60_000);
  const [stdout, stderr, code] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  clearTimeout(timer);
  console.log(stdout);
  if (
    code !== 0 ||
    !stdout.includes(SENTENCE) ||
    !stdout.includes("Title: Harbour notes")
  ) {
    console.error(stderr);
    console.error(
      `web-fetch exited ${code} without the page's text: the build cannot extract a page`,
    );
    process.exit(1);
  }
  console.log("web-fetch extracted the page");
} finally {
  await site.stop(true);
  rmSync(home, { recursive: true, force: true });
}

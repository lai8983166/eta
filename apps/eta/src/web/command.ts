/**
 * `eta-host web-fetch <url> [--offset <n>]`: what `web_fetch` gives an agent for one page, from
 * this build, with nothing else of the host started. Not in the usage: it is for checking a
 * build, which a test from source cannot do. A compiled host extracts a page's text in a worker
 * that has to be inside the executable (`resources.ts`'s `workerUrl`), and a build that lost it
 * fetched plain text and failed every HTML page.
 *
 * The check serves its page on loopback, so loopback is open here, as Settings' "local services"
 * switch opens it; every other private address stays closed.
 */
import process from "node:process";
import { parseArgs } from "node:util";
import { AppError } from "@searxng-js/sex-scrape";
import { Web } from "./service";
import { pageText } from "./tools";

export async function webFetchCommand(args: string[]): Promise<number> {
  let url: string | undefined;
  let offset = 0;
  try {
    const { values, positionals } = parseArgs({
      args,
      options: { offset: { type: "string" } },
      allowPositionals: true,
    });
    url = positionals.length === 1 ? positionals[0] : undefined;
    offset = Number(values.offset ?? 0);
  } catch {
    url = undefined;
  }
  if (url === undefined || !Number.isInteger(offset) || offset < 0) {
    console.error("Usage: eta-host web-fetch <url> [--offset <n>]");
    return 2;
  }
  const web = new Web({ warn: (message) => console.error(message) });
  try {
    web.setPrivateNetwork({ allow: [], loopback: true, invalid: [] });
    const page = await web.fetchPage(url, { offset });
    process.stdout.write(`${pageText(page)}\n`);
    return 0;
  } catch (error) {
    console.error(
      AppError.isInstance(error)
        ? `${error.code}: ${error.message}`
        : String(error),
    );
    return 1;
  } finally {
    await web.close();
  }
}

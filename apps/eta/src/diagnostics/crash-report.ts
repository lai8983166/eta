/**
 * The report macOS wrote about a process that crashed: what a native crash leaves, since nothing in
 * the process gets to write by then. Elsewhere there is none to look for.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";

/** The crash is written a little after it happened; the host's clock was noted a little before. */
const SLACK_MS = 60_000;
/** How many reports are opened, the newest first. */
const MAX_REPORTS = 20;

export interface CrashReportOptions {
  /** For a test. */
  dir?: string;
  platform?: NodeJS.Platform;
}

/** Where the report about `pid` is, from since it was last alive. */
export function crashReportOf(
  pid: number,
  aliveAt: number,
  options: CrashReportOptions = {},
): string | undefined {
  if ((options.platform ?? process.platform) !== "darwin") return undefined;
  const dir =
    options.dir ?? join(homedir(), "Library", "Logs", "DiagnosticReports");
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".ips"))
      .map((name) => join(dir, name))
      .map((path) => ({ path, at: statSync(path).mtimeMs }))
      .filter(({ at }) => at >= aliveAt - SLACK_MS)
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_REPORTS)
      .find(({ path }) =>
        new RegExp(`"pid"\\s*:\\s*${pid}\\b`).test(readFileSync(path, "utf8")),
      )?.path;
  } catch {
    // No such directory, or a report taken away meanwhile: there is none to name.
    return undefined;
  }
}

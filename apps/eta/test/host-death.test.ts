/** What the log says of a host that did not stop by itself, from real processes. */
import type { LogEntry } from "@eta/client-contracts";
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { openDiagnostics } from "../src/diagnostics/store";
import { until } from "./support/client";
import { tempDir } from "./support/host";

const fixture = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));

const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

/** A host of its own home, once it says it is ready. */
async function startMain(
  home: string,
  before: readonly string[] = [],
): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    [
      ...before,
      fixture("../src/main.ts"),
      "--port",
      "0",
      "--no-llm",
      "--no-web",
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        HOME: home,
        ETA_RELEASES_URL: "http://127.0.0.1:9/releases",
        ETA_TOKEN: "",
      },
    },
  );
  children.push(child);
  let output = "";
  child.stdout.on("data", (chunk: unknown) => (output += String(chunk)));
  child.stderr.on("data", (chunk: unknown) => (output += String(chunk)));
  await until(
    () => output.includes("\n") && output.includes('"port":'),
    45_000,
  );
  return child;
}

async function end(child: ChildProcess, signal: NodeJS.Signals): Promise<void> {
  const exited = once(child, "exit");
  child.kill(signal);
  await exited;
}

/** What is logged under `dataDir`, oldest first. */
function logged(dataDir: string): LogEntry[] {
  const store = openDiagnostics(dataDir);
  const { entries } = store.logs({});
  store.close();
  return entries.reverse();
}

const notStopped = (entries: LogEntry[]): LogEntry[] =>
  entries.filter(({ message }) => message.includes("did not stop normally"));

it("an unhandled rejection is logged, and still ends the process as a failure", async () => {
  const dataDir = await tempDir("eta-rejecting-");
  const child = spawn(
    process.execPath,
    [fixture("fixtures/rejecting-host.ts"), dataDir],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  children.push(child);
  let stderr = "";
  child.stderr.on("data", (chunk: unknown) => (stderr += String(chunk)));
  const [code] = (await once(child, "exit")) as [number | null];
  expect(code).toBe(1);
  expect(stderr).toContain("nobody waited");
  expect(stderr).toContain("the real reason");
  const entries = logged(dataDir);
  expect(entries).toMatchObject([
    {
      level: "error",
      message: "uncaught: nobody waited",
      attributes: { origin: "unhandledRejection" },
    },
  ]);
  expect(entries[0]!.detail).toContain("rejecting-host");
  expect(entries[0]!.detail).toContain("Caused by: Error: the real reason");
}, 60_000);

// Windows has no signals to send: a stop there comes over the stop pipe.
describe.skipIf(process.platform === "win32")("the next start", () => {
  it("says that a killed host did not stop normally, and when it last wrote", async () => {
    const home = await tempDir("eta-death-");
    const dataDir = join(home, ".eta");
    const killed = await startMain(home);
    await end(killed, "SIGKILL");
    const last = logged(dataDir).at(-1)!;
    await end(await startMain(home), "SIGTERM");
    const entries = logged(dataDir);
    expect(notStopped(entries)).toMatchObject([
      { level: "warn", source: "host", attributes: { pid: killed.pid } },
    ]);
    expect(notStopped(entries)[0]!.message).toContain("it was last alive at");
    expect(notStopped(entries)[0]!.message).toContain(
      new Date(last.at).toISOString(),
    );
    expect(entries.indexOf(notStopped(entries)[0]!)).toBe(
      entries.findIndex(({ id }) => id === last.id) + 1,
    );
  }, 120_000);

  it("has what held the event loop", async () => {
    const home = await tempDir("eta-death-");
    const child = await startMain(home, [
      "--preload",
      fixture("fixtures/block-event-loop.ts"),
    ]);
    const dataDir = join(home, ".eta");
    await until(
      () => logged(dataDir).some(({ message }) => message.includes("blocked")),
      30_000,
    );
    await end(child, "SIGTERM");
  }, 120_000);

  it("says nothing after a host that stopped", async () => {
    const home = await tempDir("eta-death-");
    await end(await startMain(home), "SIGTERM");
    await end(await startMain(home), "SIGTERM");
    expect(notStopped(logged(join(home, ".eta")))).toEqual([]);
  }, 120_000);

  it("says nothing of a host that is still running", async () => {
    const home = await tempDir("eta-death-");
    const first = await startMain(home);
    await end(await startMain(home), "SIGTERM");
    expect(notStopped(logged(join(home, ".eta")))).toEqual([]);
    // Nor does the second's stop pass for the first's.
    await end(first, "SIGKILL");
    await end(await startMain(home), "SIGTERM");
    expect(notStopped(logged(join(home, ".eta")))).toHaveLength(1);
  }, 180_000);

  it("says which runs the killed host had not finished", async () => {
    const home = await tempDir("eta-death-");
    const dataDir = join(home, ".eta");
    await mkdir(dataDir);
    await end(await startMain(home), "SIGKILL");
    // What the host writes when a run starts.
    const store = openDiagnostics(dataDir);
    store.runStarted({
      traceId: "0af7651916cd43dd8448eb211c80319c",
      startedAt: Date.UTC(2026, 10, 29, 11, 21),
      attributes: { agent: "a1", session: "s1" },
    });
    store.close();
    await end(await startMain(home), "SIGTERM");
    await end(await startMain(home), "SIGTERM");
    const left = logged(dataDir).filter(({ message }) =>
      message.includes("run did not finish"),
    );
    expect(left).toMatchObject([
      {
        level: "warn",
        source: "run",
        traceId: "0af7651916cd43dd8448eb211c80319c",
        attributes: { agent: "a1", session: "s1" },
      },
    ]);
    expect(left[0]!.message).toContain("2026-11-29T11:21:00.000Z");
  }, 180_000);
});

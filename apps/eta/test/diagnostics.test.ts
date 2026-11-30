/**
 * Diagnostics: what the host logs and how it is found again, what a run leaves behind, and what
 * an OpenTelemetry collector (a fake one on loopback) gets of both.
 */
import type {
  DiagnosticsSettings,
  DiagnosticsStatus,
  LogPage,
  ProblemGroup,
  RunPage,
  TraceDetail,
} from "@eta/client-contracts";
import type { Server } from "bun";
import type { Client } from "./support/client";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EncryptedCredentialTable } from "../src/credentials/table";
import { captureConsole } from "../src/diagnostics/console";
import { crashReportOf } from "../src/diagnostics/crash-report";
import { stallOf } from "../src/diagnostics/pulse";
import { DiagnosticsStore, openDiagnostics } from "../src/diagnostics/store";
import { loadSecretKey } from "../src/secret";
import { connect, until } from "./support/client";
import { tempDir } from "./support/host";
import { call, say, scriptedModels } from "./support/models";
import { remoteWorld } from "./support/remote";
import { world } from "./support/world";

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

function memoryStore(now?: () => number): DiagnosticsStore {
  const store = new DiagnosticsStore(":memory:", now);
  closers.push(() => store.close());
  return store;
}

const warn = (store: DiagnosticsStore, message: string, source = "web") =>
  store.log({ level: "warn", source, message });

describe("the log", () => {
  it("is read newest first, a page at a time", () => {
    const store = memoryStore();
    warn(store, "entry 1");
    warn(store, "entry 2");
    warn(store, "entry 3");
    const first = store.logs({ limit: 2 });
    expect(first.entries.map((entry) => entry.message)).toEqual([
      "entry 3",
      "entry 2",
    ]);
    expect(first.more).toBe(true);
    const rest = store.logs({ limit: 2, before: first.entries[1]!.id });
    expect(rest.entries.map((entry) => entry.message)).toEqual(["entry 1"]);
    expect(rest.more).toBe(false);
  });

  it("is narrowed to a level and the ones above it", () => {
    const store = memoryStore();
    store.log({ level: "info", source: "host", message: "info" });
    store.log({ level: "warn", source: "host", message: "warn" });
    store.log({ level: "error", source: "host", message: "error" });
    expect(
      store.logs({ level: "warn" }).entries.map((entry) => entry.level),
    ).toEqual(["error", "warn"]);
  });

  it("finds text in the message, the detail and the source, as it is written", () => {
    const store = memoryStore();
    warn(store, "100% full");
    warn(store, "1000 files", "disk");
    warn(store, "broke\n    at Reader.open");
    const found = (search: string) =>
      store.logs({ search }).entries.map((entry) => entry.message);
    expect(found("100%")).toEqual(["100% full"]);
    expect(found("DISK")).toEqual(["1000 files"]);
    expect(found("reader.open")).toEqual(["broke"]);
  });

  it("keeps nothing older than two weeks", () => {
    let now = 0;
    const store = memoryStore(() => now);
    warn(store, "old");
    now = 15 * 24 * 60 * 60 * 1000;
    warn(store, "new");
    store.prune();
    expect(store.logs({}).entries.map((entry) => entry.message)).toEqual([
      "new",
    ]);
  });

  it("does not bring an id back after it was cleared", () => {
    const store = memoryStore();
    warn(store, "one");
    const last = store.lastId("log");
    store.clear();
    warn(store, "two");
    expect(store.logs({}).entries[0]!.id).toBeGreaterThan(last);
  });

  it("starts on a damaged file, and keeps that run's log in memory", async () => {
    const dir = await tempDir();
    await writeFile(
      join(dir, "logs.sqlite"),
      "not a database, only text".repeat(50),
    );
    const store = openDiagnostics(dir);
    closers.push(() => store.close());
    warn(store, "still kept");
    expect(store.logs({}).entries).toHaveLength(1);
  });
});

describe("problems", () => {
  it("are the warnings and errors that say the same thing, the latest first", () => {
    const store = memoryStore();
    warn(store, "could not read https://a.test/1 after 3 tries");
    warn(store, "could not read https://b.test/2 after 5 tries");
    store.log({ level: "error", source: "llm", message: "gateway is down" });
    store.log({ level: "info", source: "host", message: "started" });
    expect(store.problems()).toMatchObject([
      { level: "error", source: "llm", count: 1 },
      {
        level: "warn",
        source: "web",
        count: 2,
        message: "could not read https://b.test/2 after 5 tries",
      },
    ]);
  });

  it("lead to their entries", () => {
    const store = memoryStore();
    warn(store, "took 12 ms");
    warn(store, "something else");
    warn(store, "took 90 ms");
    const [latest] = store.problems();
    expect(
      store
        .logs({ fingerprint: latest!.fingerprint })
        .entries.map((entry) => entry.message),
    ).toEqual(["took 90 ms", "took 12 ms"]);
  });
});

describe("credentials", () => {
  it.each([
    ["Authorization: Bearer abcdefghijkl", "abcdefghijkl"],
    ["GET https://x.test/?access_token=abcdefgh&page=2", "abcdefgh"],
    ["https://user:hunter22@x.test/repo.git", "hunter22"],
    ['{"apiKey":"abcdef123456"}', "abcdef123456"],
    ["key sk-example-000000000000 was refused", "000000000000"],
    ["accessToken=abcdef123456", "abcdef123456"],
    ['{"clientSecret": "abcdef123456"}', "abcdef123456"],
    ["Authorization: Token abcdef123456", "abcdef123456"],
    ["Cookie: theme=dark; session=abcdef123456", "abcdef123456"],
    ["cloning https://abcdef123456@x.test/repo.git", "abcdef123456"],
    ["POST /hooks/abcdefghijklmnopqrstuvwxyz012345", "abcdefghijklmnop"],
    [
      "opened url=/share/abcdefghijklmnopqrstuvwxyz0123456789abcdefg/index.html",
      "abcdefghijklmnop",
    ],
    [
      "GET x.test:80/preview/v1-abc.1796000000.abcdefghijklmnopqrstuvwxyz/",
      "abcdefghijklmnop",
    ],
  ])("%s is kept without its value", (message, secret) => {
    const store = memoryStore();
    warn(store, message);
    expect(store.logs({}).entries[0]!.message).not.toContain(secret);
  });

  it("the host knows are taken out wherever they are", () => {
    const store = memoryStore();
    store.setSecrets(() => ["plain words"]);
    store.log({
      level: "warn",
      source: "web",
      message: "said plain words",
      detail: "plain words again",
      attributes: { header: "plain words" },
    });
    expect(JSON.stringify(store.logs({}))).not.toContain("plain words");
  });

  it("in a span's name and attributes are taken out as well", () => {
    const store = memoryStore();
    store.setSecrets(() => ["plain words"]);
    store.span({
      traceId: "t",
      spanId: "s",
      parentId: null,
      kind: "tool",
      name: "execute_tool plain words",
      startedAt: 0,
      endedAt: 1,
      ok: true,
      attributes: { "gen_ai.tool.call.id": "plain words" },
    });
    expect(JSON.stringify(store.trace("t"))).not.toContain("plain words");
  });

  it("of the model services and sign-ins a host holds are known to it", async () => {
    const dataDir = await tempDir();
    await writeFile(
      join(dataDir, "config.json"),
      JSON.stringify({
        providers: [
          {
            id: "mine",
            baseUrl: "https://models.test/v1",
            apiKey: "provider-value-1",
            headers: {
              "x-tenant": "header-value-2",
              "anthropic-version": "2023-06-01",
            },
            models: [],
          },
        ],
      }),
    );
    const { w, store } = await diagnosed({ dataDir });
    new EncryptedCredentialTable(w.host.db, loadSecretKey(dataDir)).write(
      "mcp",
      "server",
      "tokens",
      {
        access_token: "sign-in-value-3",
        scope: "read-everything",
        token_endpoint: "https://auth.test/token",
        token_endpoint_auth_method: "client_secret_post",
      },
    );
    warn(
      store,
      "provider-value-1 header-value-2 sign-in-value-3 2023-06-01 read-everything https://auth.test/token client_secret_post",
    );
    expect(store.logs({}).entries[0]!.message).toBe(
      "[redacted] [redacted] [redacted] 2023-06-01 read-everything https://auth.test/token client_secret_post",
    );
  });

  it("are looked for in no more text than is kept, within a margin", () => {
    const store = memoryStore();
    store.log({
      level: "warn",
      source: "web",
      message: `broke\n${"token".repeat(200_000)}`,
    });
    expect(store.logs({}).entries[0]!.detail!.length).toBeLessThan(20_000);
  });

  it("are still taken out, and the entry kept, when they can no longer be read", () => {
    const store = memoryStore();
    const read = vi.fn(() => ["plain words"]);
    store.setSecrets(read);
    warn(store, "while it runs");
    read.mockImplementation(() => {
      throw new Error("Cannot use a closed database");
    });
    warn(store, "stopped with plain words");
    expect(store.logs({}).entries[0]!.message).toBe("stopped with [redacted]");
  });

  it.each([
    "the token gate is on: 3 tokens in https://x.test/a/b",
    "ran .git/hooks/pre-commit.sample in /usr/share/applications",
    "https://x.test/docs/share/a-page-with-a-long-name",
  ])("do not cost ordinary text anything: %s", (message) => {
    const store = memoryStore();
    warn(store, message);
    expect(store.logs({}).entries[0]!.message).toBe(message);
  });
});

describe("the console", () => {
  /** A console that writes nowhere but `lines`, with a store listening to it. */
  function captured() {
    const lines: string[] = [];
    const print = (...args: unknown[]): void => {
      lines.push(args.join(" "));
    };
    const target = { debug: print, info: print, warn: print, error: print };
    const store = memoryStore();
    closers.push(captureConsole(store, target));
    return { target, store, lines };
  }

  it("still prints, and names where a line comes from", () => {
    const { target, store, lines } = captured();
    target.warn("[eta] web: no such host");
    target.error("[cpa] panic");
    target.warn("[eta] something happened");
    expect(lines.join("")).toContain("[eta] web: no such host");
    expect(store.logs({}).entries).toMatchObject([
      { level: "warn", source: "host", message: "something happened" },
      { level: "error", source: "cpa", message: "panic" },
      { level: "warn", source: "web", message: "no such host" },
    ]);
  });

  it("keeps an error's stack under its message", () => {
    const { target, store } = captured();
    target.error("[eta] llm: it broke:", new Error("no route"));
    const [entry] = store.logs({}).entries;
    expect(entry!.message).toBe("it broke: no route");
    expect(entry!.detail).toContain("Error: no route");
  });

  it("keeps what caused an error, and what an aggregate is made of", () => {
    const { target, store } = captured();
    target.error(
      new Error("outer", {
        cause: new AggregateError([new Error("one"), new Error("two")], "both"),
      }),
    );
    const { detail } = store.logs({}).entries[0]!;
    expect(detail).toContain("Caused by: AggregateError: both");
    expect(detail).toContain("Error: one");
    expect(detail).toContain("Error: two");
  });

  it("keeps an error that is its own cause", () => {
    const { target, store } = captured();
    const error = new Error("round");
    error.cause = error;
    target.error(error);
    expect(store.logs({}).entries[0]!.detail).toContain("Error: round");
  });

  it("does not go round when the store itself says something", () => {
    const { target, store } = captured();
    store.onChange(() => target.warn("again"));
    target.warn("once");
    expect(store.logs({}).entries).toHaveLength(1);
  });
});

/** One request the collector got. */
interface Received {
  path: string;
  headers: Headers;
  body: unknown;
}

function collector(answer: () => Response = () => Response.json({})): {
  url: string;
  received: Received[];
  answerWith: (next: () => Response) => void;
} {
  const received: Received[] = [];
  let current = answer;
  const server: Server<undefined> = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      received.push({
        path: new URL(request.url).pathname,
        headers: request.headers,
        body: await request.json(),
      });
      return current();
    },
  });
  closers.push(() => server.stop(true));
  return {
    url: `http://127.0.0.1:${server.port}`,
    received,
    answerWith: (next) => {
      current = next;
    },
  };
}

const settingsOf = (client: Client) =>
  client.section<DiagnosticsSettings>("diagnostics", "settings");
const statusOf = (client: Client) =>
  client.section<DiagnosticsStatus>("diagnostics", "status");

/** A host whose log the test writes to. */
async function diagnosed(
  options: Parameters<typeof world>[0] = {},
): Promise<{ w: Awaited<ReturnType<typeof world>>; store: DiagnosticsStore }> {
  const store = memoryStore();
  const w = await world({ ...options, diagnostics: store });
  w.client.subscribe("diagnostics");
  await until(() => settingsOf(w.client) !== undefined);
  return { w, store };
}

describe("over the wire", () => {
  it("says when there is something new, and reads it", async () => {
    const { w, store } = await diagnosed();
    const before = statusOf(w.client)!.lastLogId;
    store.log({ level: "error", source: "llm", message: "gateway is down" });
    await until(() => statusOf(w.client)!.lastLogId > before);
    expect(statusOf(w.client)!.errors).toBe(1);
    const page = (await w.client.call("diagnostics", "logs", {
      search: "gateway",
    })) as LogPage;
    expect(page.entries).toMatchObject([{ message: "gateway is down" }]);
    const problems = (await w.client.call(
      "diagnostics",
      "problems",
    )) as ProblemGroup[];
    expect(problems).toMatchObject([{ source: "llm", count: 1 }]);
  });

  it("keeps that a client came and went, and what it was refused", async () => {
    const { w, store } = await diagnosed();
    await expect(w.client.call("diagnostics", "nothing")).rejects.toThrow();
    const other = await connect(`ws://127.0.0.1:${w.host.port}/ws`);
    await other.hello();
    other.close();
    await until(
      () => store.logs({ search: "client disconnected" }).entries.length > 0,
    );
    expect(store.logs({ search: "client connected" }).entries[0]).toMatchObject(
      { level: "debug", source: "client" },
    );
    const [closed] = store.logs({ search: "client disconnected" }).entries;
    expect(closed).toMatchObject({ level: "info", source: "client" });
    expect(closed!.attributes.code).toBeTypeOf("number");
    expect(
      store.logs({ search: "diagnostics.nothing failed" }).entries,
    ).toMatchObject([{ level: "info", source: "call" }]);
    expect(store.problems()).toEqual([]);
  });

  it("keeps that a machine came online and went", async () => {
    const store = memoryStore();
    const r = await remoteWorld({ diagnostics: store });
    await r.daemon.stop();
    await until(
      () => store.logs({ search: "went offline" }).entries.length > 0,
    );
    expect(
      store
        .logs({ search: "line" })
        .entries.filter(({ source }) => source === "machine")
        .map(({ attributes }) => attributes.machine),
    ).toEqual([r.daemon.machineId, r.daemon.machineId]);
  });

  it("refuses a level there is not", async () => {
    const { w } = await diagnosed();
    await expect(
      w.client.call("diagnostics", "logs", { level: "loud" }),
    ).rejects.toThrow("no such level");
  });

  it("a report has the build, how the host came and went, failed runs and warnings", async () => {
    const { w, store } = await diagnosed();
    warn(store, "no such host");
    store.log({ level: "info", source: "host", message: "stopped (SIGTERM)" });
    store.span({
      traceId: "0af7651916cd43dd8448eb211c80319c",
      spanId: "b7ad6b7169203331",
      parentId: null,
      kind: "run",
      name: "invoke_agent",
      startedAt: 0,
      endedAt: 1500,
      ok: false,
      attributes: { "eta.run.status": "failed" },
    });
    const { text } = (await w.client.call("diagnostics", "report")) as {
      text: string;
    };
    expect(text).toContain("eta-host dev");
    expect(text).toContain("WARN [web] no such host");
    expect(text).toContain("INFO [host] stopped (SIGTERM)");
    expect(text).toContain("failed 1500 ms");
  });
});

describe("a run", () => {
  it("leaves its model calls and tools, with times and without what was said", async () => {
    const { models } = scriptedModels((request) =>
      request.lastRole === "toolResult"
        ? say("the private answer")
        : call("no_such_tool", { secret: "the private argument" }),
    );
    const { w, store } = await diagnosed({ models });
    const ada = await w.agent("Ada");
    const project = await w.project();
    const group = await w.group(project.id, [ada.id]);
    await w.send(group.id, "the private question");
    await until(() => store.runs({}).runs.length > 0);

    const { runs } = (await w.client.call("diagnostics", "runs")) as RunPage;
    expect(runs[0]).toMatchObject({
      agentId: ada.id,
      status: "completed",
      modelCalls: 2,
      toolCalls: 1,
      toolErrors: 1,
    });
    const trace = (await w.client.call("diagnostics", "trace", {
      traceId: runs[0]!.traceId,
    })) as TraceDetail;
    expect(trace.spans.map((span) => span.kind)).toEqual([
      "run",
      "model",
      "tool",
      "model",
    ]);
    expect(new Set(trace.spans.slice(1).map((span) => span.parentId))).toEqual(
      new Set([trace.spans[0]!.spanId]),
    );
    expect(JSON.stringify(trace)).not.toContain("private");
    const tool = trace.spans.find((span) => span.kind === "tool")!;
    expect(tool.attributes["error.type"]).toBe("unknown_tool");
  });

  it("counts the wait for a model's answer as the model's", async () => {
    const answered = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    const { models } = scriptedModels(async () => {
      asked.resolve();
      await answered.promise;
      return say("done");
    });
    const { w, store } = await diagnosed({ models });
    const ada = await w.agent("Ada");
    const project = await w.project();
    const group = await w.group(project.id, [ada.id]);
    await w.send(group.id, "hello");
    await asked.promise;
    const waited = Date.now();
    await until(() => Date.now() > waited + 20);
    answered.resolve();
    await until(() => store.runs({}).runs.length > 0);
    const { spans } = store.trace(store.runs({}).runs[0]!.traceId);
    const model = spans.find((span) => span.kind === "model")!;
    expect(model.startedAt).toBeLessThanOrEqual(waited);
    expect(model.endedAt).toBeGreaterThan(waited + 20);
  });

  it("that fails is an error in the log, tied to the run", async () => {
    const { models } = scriptedModels(() => ({
      ...say(""),
      stopReason: "error",
      errorMessage: "invalid api request",
    }));
    const { w, store } = await diagnosed({ models });
    const ada = await w.agent("Ada");
    const project = await w.project();
    const group = await w.group(project.id, [ada.id]);
    await w.send(group.id, "hello");
    await until(() => store.runs({}).runs.length > 0);
    const [run] = store.runs({}).runs;
    expect(run!.status).toBe("failed");
    const { logs, spans } = store.trace(run!.traceId);
    expect(logs).toMatchObject([
      { level: "error", source: "run", attributes: { agent: ada.id } },
    ]);
    const asked = spans.filter((span) => span.kind === "model");
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((span) => !span.ok)).toBe(true);
  });
});

describe("the export", () => {
  it("is off until a collector is named", async () => {
    const { w } = await diagnosed();
    expect(settingsOf(w.client)!.export).toMatchObject({
      enabled: false,
      endpoint: "",
    });
    await expect(
      w.client.call("diagnostics", "setExport", { enabled: true }),
    ).rejects.toThrow("invalid_endpoint");
  });

  it.each([
    "collector:4318",
    "ftp://x.test",
    "https://user:pass@x.test",
    "https://x.test/?key=1",
  ])("refuses the address %s", async (endpoint) => {
    const { w } = await diagnosed();
    await expect(
      w.client.call("diagnostics", "setExport", { endpoint }),
    ).rejects.toThrow("invalid_endpoint");
  });

  it("sends what is written from then on, as OTLP, with the headers", async () => {
    const { url, received } = collector();
    const { w, store } = await diagnosed();
    warn(store, "before it was on");
    await w.client.call("diagnostics", "setExport", {
      endpoint: `${url}/`,
      enabled: true,
    });
    await w.client.call("diagnostics", "setHeader", {
      name: "X-Team",
      value: "blue-team-value",
    });
    store.log({
      level: "error",
      source: "llm",
      message: "gateway is down",
      traceId: "0af7651916cd43dd8448eb211c80319c",
    });
    await w.host.product.exporter.flush();

    expect(received.map(({ path }) => path)).toEqual(["/v1/logs"]);
    expect(received[0]!.headers.get("x-team")).toBe("blue-team-value");
    expect(received[0]!.headers.get("content-type")).toBe("application/json");
    expect(received[0]!.body).toMatchObject({
      resourceLogs: [
        {
          resource: {
            attributes: expect.arrayContaining([
              { key: "service.name", value: { stringValue: "eta-host" } },
            ]),
          },
          scopeLogs: [
            {
              logRecords: [
                {
                  severityNumber: 17,
                  severityText: "ERROR",
                  body: { stringValue: "gateway is down" },
                  traceId: "0af7651916cd43dd8448eb211c80319c",
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it("sends spans under their parent", async () => {
    const { url, received } = collector();
    const { w, store } = await diagnosed();
    await w.client.call("diagnostics", "setExport", {
      endpoint: url,
      enabled: true,
      logs: false,
    });
    store.span({
      traceId: "0af7651916cd43dd8448eb211c80319c",
      spanId: "b7ad6b7169203331",
      parentId: "00f067aa0ba902b7",
      kind: "tool",
      name: "execute_tool read",
      startedAt: 1000,
      endedAt: 1250,
      ok: false,
      attributes: { "gen_ai.tool.name": "read", count: 2 },
    });
    warn(store, "not asked for");
    await w.host.product.exporter.flush();

    expect(received.map(({ path }) => path)).toEqual(["/v1/traces"]);
    expect(received[0]!.body).toMatchObject({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  spanId: "b7ad6b7169203331",
                  parentSpanId: "00f067aa0ba902b7",
                  startTimeUnixNano: "1000000000",
                  endTimeUnixNano: "1250000000",
                  attributes: [
                    { key: "gen_ai.tool.name", value: { stringValue: "read" } },
                    { key: "count", value: { intValue: "2" } },
                  ],
                  status: { code: 2 },
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it("keeps what a collector that is away did not take, and says why", async () => {
    const { url, received, answerWith } = collector(
      () => new Response("", { status: 503 }),
    );
    const { w, store } = await diagnosed();
    await w.client.call("diagnostics", "setExport", {
      endpoint: url,
      enabled: true,
    });
    warn(store, "one");
    await w.host.product.exporter.flush();
    await until(() => statusOf(w.client)!.export.error === "HTTP 503");
    expect(w.host.product.exporter.status().pending).toBe(1);
    expect(store.logs({ level: "warn" }).entries).toHaveLength(1);

    answerWith(() => Response.json({}));
    await w.host.product.exporter.flush();
    expect(received).toHaveLength(2);
    expect(w.host.product.exporter.status()).toMatchObject({
      pending: 0,
      error: null,
    });
  });

  it("is not held up by a batch the collector will never take", async () => {
    const { url, answerWith } = collector(
      () => new Response("", { status: 400 }),
    );
    const { w, store } = await diagnosed();
    await w.client.call("diagnostics", "setExport", {
      endpoint: url,
      enabled: true,
    });
    warn(store, "one");
    await w.host.product.exporter.flush();
    expect(w.host.product.exporter.status()).toMatchObject({
      pending: 0,
      error: "HTTP 400",
    });
    answerWith(() => Response.json({}));
    warn(store, "two");
    await w.host.product.exporter.flush();
    expect(w.host.product.exporter.status().error).toBeNull();
  });

  it("does not follow a redirect with the headers", async () => {
    const elsewhere = collector();
    const { url } = collector(() => Response.redirect(elsewhere.url, 307));
    const { w, store } = await diagnosed();
    await w.client.call("diagnostics", "setExport", {
      endpoint: url,
      enabled: true,
    });
    warn(store, "one");
    await w.host.product.exporter.flush();
    expect(elsewhere.received).toEqual([]);
    expect(w.host.product.exporter.status().pending).toBe(1);
  });

  it("says a header's name and never its value, which the log does not hold either", async () => {
    const { w, store } = await diagnosed();
    await w.client.call("diagnostics", "setExport", {
      endpoint: "http://collector.test:4318",
    });
    await w.client.call("diagnostics", "setHeader", {
      name: "x-team",
      value: "blue-team-value",
    });
    await until(() => settingsOf(w.client)!.headers.length === 1);
    expect(settingsOf(w.client)!.headers).toEqual(["x-team"]);
    warn(store, "sent blue-team-value");
    expect(store.logs({}).entries[0]!.message).toBe("sent [redacted]");
    expect(JSON.stringify(w.client.frames)).not.toContain("blue-team-value");
  });

  it("gives its headers to no other collector", async () => {
    const first = collector();
    const second = collector();
    const { w } = await diagnosed();
    const { client } = w;
    await client.call("diagnostics", "setExport", { endpoint: first.url });
    await client.call("diagnostics", "setHeader", {
      name: "x-team",
      value: "blue-team-value",
    });
    // Another path at the same place is the same collector.
    await client.call("diagnostics", "setExport", {
      endpoint: `${first.url}/otlp`,
    });
    expect(w.host.product.exporter.headerNames).toEqual(["x-team"]);
    await client.call("diagnostics", "setExport", { endpoint: second.url });
    await client.call("diagnostics", "testExport");
    expect(second.received[0]!.headers.has("x-team")).toBe(false);
  });

  it("takes no header before there is a collector", async () => {
    const { w } = await diagnosed();
    await expect(
      w.client.call("diagnostics", "setHeader", { name: "x-team", value: "v" }),
    ).rejects.toThrow("invalid_endpoint");
  });

  it.each([
    ["content-type", "text/plain"],
    ["two words", "value"],
    ["x-team", "one\r\nx-other: two"],
  ])("refuses the header %s", async (name, value) => {
    const { w } = await diagnosed();
    await w.client.call("diagnostics", "setExport", {
      endpoint: "http://collector.test:4318",
    });
    await expect(
      w.client.call("diagnostics", "setHeader", { name, value }),
    ).rejects.toThrow("invalid_header");
  });

  it("is tried before it is on, and the answer is said", async () => {
    const { url, received, answerWith } = collector();
    const { w } = await diagnosed();
    await w.client.call("diagnostics", "setExport", { endpoint: url });
    expect(await w.client.call("diagnostics", "testExport")).toEqual({
      ok: true,
    });
    expect(received).toHaveLength(1);
    answerWith(() => new Response("", { status: 401 }));
    expect(await w.client.call("diagnostics", "testExport")).toEqual({
      ok: false,
      error: "HTTP 401",
    });
  });

  it("says how many a collector left out", async () => {
    const { url } = collector(() =>
      Response.json({
        partialSuccess: { rejectedLogRecords: "1", errorMessage: "too old" },
      }),
    );
    const { w, store } = await diagnosed();
    await w.client.call("diagnostics", "setExport", {
      endpoint: url,
      enabled: true,
    });
    warn(store, "one");
    await w.host.product.exporter.flush();
    expect(w.host.product.exporter.status()).toMatchObject({
      pending: 0,
      error: "the collector left out 1: too old",
    });
  });
});

describe("the pulse", () => {
  it.each([
    // late, processor time, what is said
    [1500, 1400, undefined],
    [3000, 2900, "blocked for 3.0 s"],
    [8000, 100, undefined],
    [3_600_000, 50, "did not run for 3600.0 s"],
  ])("a tick %d ms late on %d ms of processor: %s", (late, cpu, said) => {
    expect(stallOf(late, cpu)?.message ?? "").toContain(said ?? "");
    expect(stallOf(late, cpu) === undefined).toBe(said === undefined);
  });
});

describe("a crash report", () => {
  it("is the newest about that process, since it was last alive", async () => {
    const dir = await tempDir();
    const aliveAt = Date.now();
    await writeFile(join(dir, "other.ips"), '{}\n{"pid" : 1234, "x": 1}');
    await writeFile(join(dir, "eta-host.ips"), '{}\n{"pid" : 123, "x": 1}');
    const found = (pid: number, since = aliveAt) =>
      crashReportOf(pid, since, { dir, platform: "darwin" });
    expect(found(123)).toBe(join(dir, "eta-host.ips"));
    expect(found(12)).toBeUndefined();
    expect(found(123, aliveAt + 3_600_000)).toBeUndefined();
  });
});

/**
 * Sending the log and the runs' timings to an OpenTelemetry collector, over OTLP/HTTP.
 *
 * It reads what the store holds after the last row the collector took, so a collector that is away
 * gets what it missed once it is back (as far as the store reaches), and a restart loses nothing.
 * Off until the user names a collector, and then it starts with what is written from that moment.
 *
 * A failure is this module's status, never a log entry: an entry about a failed export would be
 * the next thing to export.
 */
import type {
  ExportSettings,
  ExportStatus,
  ExportTest,
} from "@eta/client-contracts";
import type { EncryptedCredentialTable } from "../credentials/table";
import type { SettingStore } from "../settings/store";
import type { Resource } from "./otlp";
import type { DiagnosticsStore, DiagnosticsTable } from "./store";
import { randomBytes } from "node:crypto";
import { logsRequest, tracesRequest } from "./otlp";

const SETTING = "diagnostics.export";
const CREDENTIAL = ["diagnostics", "export", "headers"] as const;
const BATCH = 200;
const INTERVAL_MS = 5000;
const MAX_INTERVAL_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 10_000;
const MAX_HEADERS = 20;

const DEFAULTS: ExportSettings = {
  enabled: false,
  endpoint: "",
  logs: true,
  traces: true,
};

/** Header names the request itself decides. */
const OWN_HEADERS = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "host",
  "transfer-encoding",
]);

/** The base address as it is kept: no slash at the end, and nothing secret in it. */
export function normalizeEndpoint(text: string): string {
  const typed = text.trim();
  if (typed === "") return "";
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    throw new Error("invalid_endpoint: not an address");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("invalid_endpoint: not http or https");
  if (url.username !== "" || url.password !== "")
    throw new Error("invalid_endpoint: credentials go in a header");
  if (url.search !== "" || url.hash !== "")
    throw new Error("invalid_endpoint: no query or fragment");
  return url.href.replace(/\/+$/, "");
}

const originOf = (endpoint: string): string =>
  endpoint === "" ? "" : new URL(endpoint).origin;

/** What the collector made of a batch. */
type Outcome =
  | { kind: "taken"; rejected?: string }
  /** It will never take this batch. */
  | { kind: "refused"; error: string }
  | { kind: "retry"; error: string };

function rejectedOf(body: string): string | undefined {
  let partial:
    | {
        rejectedLogRecords?: string | number;
        rejectedSpans?: string | number;
        errorMessage?: string;
      }
    | undefined;
  try {
    partial = (JSON.parse(body) as { partialSuccess?: typeof partial })
      .partialSuccess;
  } catch {
    // A collector may answer a success with nothing, or in another format.
    return undefined;
  }
  const count = Number(
    partial?.rejectedLogRecords ?? partial?.rejectedSpans ?? 0,
  );
  return count > 0
    ? `the collector left out ${count}: ${partial?.errorMessage ?? ""}`
    : undefined;
}

export interface ExporterOptions {
  store: DiagnosticsStore;
  settings: SettingStore;
  credentials: EncryptedCredentialTable;
  resource: Omit<Resource, "instanceId">;
  /** Told when the status or the settings moved. */
  changed: () => void;
  fetch?: typeof fetch;
  intervalMs?: number;
}

export class Exporter {
  readonly #options: ExporterOptions;
  readonly #fetch: typeof fetch;
  readonly #interval: number;
  #settings: ExportSettings;
  #headers: Record<string, string>;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #going: Promise<void> | undefined;
  #failures = 0;
  #sentAt: number | null = null;
  #error: string | null = null;
  #closed = false;

  constructor(options: ExporterOptions) {
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
    this.#interval = options.intervalMs ?? INTERVAL_MS;
    const kept = options.settings.get(SETTING) as
      | Partial<ExportSettings>
      | undefined;
    this.#settings = { ...DEFAULTS, ...kept };
    this.#headers = (options.credentials.read(...CREDENTIAL) ?? {}) as Record<
      string,
      string
    >;
    this.#schedule();
  }

  get settings(): ExportSettings {
    return { ...this.#settings };
  }

  get headerNames(): string[] {
    return Object.keys(this.#headers);
  }

  /** The header values, which the log must not hold. */
  secrets(): string[] {
    return Object.values(this.#headers);
  }

  status(): ExportStatus {
    const { store } = this.#options;
    return {
      sentAt: this.#sentAt,
      error: this.#error,
      pending: this.#tables().reduce(
        (sum, table) => sum + store.countAfter(table, store.cursor(table)),
        0,
      ),
    };
  }

  set(change: Partial<ExportSettings>): ExportSettings {
    const { store, settings } = this.#options;
    const next = {
      ...this.#settings,
      ...change,
      ...(change.endpoint === undefined
        ? {}
        : { endpoint: normalizeEndpoint(change.endpoint) }),
    };
    if (next.enabled && next.endpoint === "")
      throw new Error("invalid_endpoint: not an address");
    const before = this.#tables();
    // The headers were given for one collector: another one does not get them.
    if (originOf(next.endpoint) !== originOf(this.#settings.endpoint))
      this.#keepHeaders({});
    this.#settings = next;
    // What turns on now starts with what is written from now on.
    for (const table of this.#tables())
      if (!before.includes(table)) store.setCursor(table, store.lastId(table));
    settings.set(SETTING, next);
    this.#reset();
    return this.settings;
  }

  setHeader(name: string, value: string | null): string[] {
    if (this.#settings.endpoint === "")
      throw new Error("invalid_endpoint: not an address");
    const key = name.trim().toLowerCase();
    if (!/^[\w!#$%&'*+.^`|~-]{1,100}$/.test(key) || OWN_HEADERS.has(key))
      throw new Error("invalid_header: not a header name");
    const next = { ...this.#headers };
    if (value === null) {
      delete next[key];
    } else {
      const clean = value.trim();
      // Visible ASCII: what a header may carry, so a line break cannot add another.
      if (!/^[\x20-\x7E]{1,4000}$/.test(clean))
        throw new Error("invalid_header: not a header value");
      next[key] = clean;
    }
    if (Object.keys(next).length > MAX_HEADERS)
      throw new Error("invalid_header: too many headers");
    this.#keepHeaders(next);
    this.#reset();
    return this.headerNames;
  }

  /** Send one entry now, whether or not exporting is on, and say what came of it. */
  async test(): Promise<ExportTest> {
    if (this.#settings.endpoint === "")
      throw new Error("invalid_endpoint: not an address");
    const outcome = await this.#post(
      "/v1/logs",
      logsRequest(this.#resource(), [
        {
          id: 0,
          at: Date.now(),
          level: "info",
          source: "diagnostics",
          message: "eta test entry",
          detail: null,
          fingerprint: "test",
          traceId: randomBytes(16).toString("hex"),
          spanId: null,
          attributes: {},
        },
      ]),
    );
    if (outcome.kind !== "taken") return { ok: false, error: outcome.error };
    return outcome.rejected === undefined
      ? { ok: true }
      : { ok: false, error: outcome.rejected };
  }

  /** Send everything there is, up to the first failure. */
  flush(): Promise<void> {
    this.#going ??= this.#send().finally(() => {
      this.#going = undefined;
    });
    return this.#going;
  }

  /** Stop. What was not sent yet is sent by the next process. */
  async close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#timer);
    await this.#going;
  }

  /** What is being exported. */
  #tables(): DiagnosticsTable[] {
    const { enabled, logs, traces } = this.#settings;
    if (!enabled) return [];
    return [
      ...(logs ? (["log"] as const) : []),
      ...(traces ? (["span"] as const) : []),
    ];
  }

  #keepHeaders(headers: Record<string, string>): void {
    if (Object.keys(headers).length === 0)
      this.#options.credentials.erase(...CREDENTIAL);
    else this.#options.credentials.write(...CREDENTIAL, headers);
    this.#headers = headers;
  }

  #resource(): Resource {
    return {
      ...this.#options.resource,
      instanceId: this.#options.store.instanceId(),
    };
  }

  #reset(): void {
    this.#failures = 0;
    this.#error = null;
    this.#schedule();
    this.#options.changed();
  }

  #schedule(): void {
    clearTimeout(this.#timer);
    if (this.#closed || !this.#settings.enabled) return;
    const wait = Math.min(
      this.#interval * 2 ** Math.min(this.#failures, 10),
      MAX_INTERVAL_MS,
    );
    this.#timer = setTimeout(() => {
      void this.flush().finally(() => this.#schedule());
    }, wait);
    // Exporting keeps no process alive.
    this.#timer.unref();
  }

  async #send(): Promise<void> {
    const before = JSON.stringify([this.#sentAt, this.#error]);
    let failed = false;
    for (const table of this.#tables())
      failed = !(await this.#sendTable(table)) || failed;
    this.#failures = failed ? this.#failures + 1 : 0;
    if (JSON.stringify([this.#sentAt, this.#error]) !== before)
      this.#options.changed();
  }

  /** Whether the collector took all of `table`. */
  async #sendTable(table: DiagnosticsTable): Promise<boolean> {
    const { store } = this.#options;
    while (!this.#closed && this.#tables().includes(table)) {
      const cursor = store.cursor(table);
      const rows =
        table === "log"
          ? store.logsAfter(cursor, BATCH)
          : store.spansAfter(cursor, BATCH);
      const last = rows.at(-1);
      if (last === undefined) return true;
      const outcome = await (table === "log"
        ? this.#post(
            "/v1/logs",
            logsRequest(
              this.#resource(),
              rows as ReturnType<DiagnosticsStore["logsAfter"]>,
            ),
          )
        : this.#post(
            "/v1/traces",
            tracesRequest(
              this.#resource(),
              rows as ReturnType<DiagnosticsStore["spansAfter"]>,
            ),
          ));
      if (outcome.kind === "retry") {
        this.#error = outcome.error;
        return false;
      }
      // A batch it will never take would hold up everything behind it.
      store.setCursor(table, last.id);
      if (outcome.kind === "refused") {
        this.#error = outcome.error;
        continue;
      }
      this.#sentAt = Date.now();
      this.#error = outcome.rejected ?? null;
    }
    return true;
  }

  async #post(path: string, body: unknown): Promise<Outcome> {
    let response: Response;
    let text: string;
    try {
      response = await this.#fetch(`${this.#settings.endpoint}${path}`, {
        method: "POST",
        headers: { ...this.#headers, "content-type": "application/json" },
        body: JSON.stringify(body),
        // The headers are for this address and no other.
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await response.text();
    } catch (error) {
      return {
        kind: "retry",
        error: error instanceof Error ? error.message : String(error),
      };
    }
    if (response.ok) {
      const rejected = rejectedOf(text);
      return rejected === undefined
        ? { kind: "taken" }
        : { kind: "taken", rejected };
    }
    const error = `HTTP ${response.status}`;
    // What is wrong with the batch itself; everything else may come right (a token, a path).
    return response.status === 400 ||
      response.status === 413 ||
      response.status === 422
      ? { kind: "refused", error }
      : { kind: "retry", error };
  }
}

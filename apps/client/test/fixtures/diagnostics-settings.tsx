import type {
  AgentView,
  DiagnosticsSettings as DiagnosticsSettingsView,
  DiagnosticsStatus,
  LogEntry,
  LogQuery,
  ProblemGroup,
  RunTrace,
  SpanView,
} from "@eta/client-contracts";
import { LOG_LEVELS } from "@eta/client-contracts";
import { mount, signal, Text, UrlScheme, View, windowSize } from "nsh";
import {
  createElementPicker,
  ElementPicking,
} from "../../src/components/element-picker";
import { DiagnosticsSettings } from "../../src/pages/settings/diagnostics";
import { createHost, Host } from "../../src/services/host";

// Settings › Logs & debugging over a host that answers as the real one does: it filters by level,
// text and fingerprint, pages with `before`, keeps header names only, and refuses what it cannot
// use. The address picks the host: `.../old` has no diagnostics, `.../many` more than one page of
// entries, `.../clean` no problems, `.../held` answers a search for "slow" only when told to.
// "Log one more" writes an entry.

const page = UrlScheme.url()?.split("/").at(-1);
const now = Date.now();

const entry = (id: number, change: Partial<LogEntry>): LogEntry => ({
  id,
  at: now - 1000 * (1000 - id),
  level: "info",
  source: "web",
  message: `entry ${id}`,
  detail: null,
  fingerprint: `f${id}`,
  traceId: null,
  attributes: {},
  ...change,
});

let logs: LogEntry[] = [
  entry(4, {
    level: "error",
    source: "llm",
    message: "model refused",
    detail: "Error: model refused\n    at call (llm.ts:1)",
    fingerprint: "refused",
    traceId: "trace-1",
    attributes: { status: 401 },
  }),
  entry(3, { level: "warn", message: "slow page", fingerprint: "slow" }),
  entry(2, {
    level: "error",
    source: "llm",
    message: "model refused",
    fingerprint: "refused",
  }),
  entry(1, { message: "host started" }),
];
if (page === "many")
  logs = Array.from({ length: 103 }, (_, index) => entry(103 - index, {}));

const runs: RunTrace[] = [
  {
    id: 2,
    traceId: "trace-2",
    agentId: null,
    sessionId: "0123456789abcdef",
    startedAt: now,
    endedAt: now,
    status: "aborted",
    modelCalls: 0,
    toolCalls: 0,
    toolErrors: 0,
  },
  {
    id: 1,
    traceId: "trace-1",
    agentId: "a-bo",
    sessionId: "s-1",
    startedAt: now - 4000,
    endedAt: now,
    status: "failed",
    modelCalls: 1,
    toolCalls: 2,
    toolErrors: 1,
  },
];

const span = (id: string, change: Partial<SpanView>): SpanView => ({
  spanId: id,
  parentId: "root",
  kind: "run",
  name: "invoke_agent",
  startedAt: now - 4000,
  endedAt: now,
  ok: true,
  attributes: {},
  ...change,
});
const traces: Record<string, SpanView[]> = {
  "trace-1": [
    span("root", {
      parentId: null,
      ok: false,
      attributes: {
        "gen_ai.agent.id": "a-bo",
        "gen_ai.conversation.id": "s-1",
        "eta.run.status": "failed",
      },
    }),
    span("m", {
      kind: "model",
      name: "chat sonnet",
      endedAt: now - 2000,
      attributes: {
        "gen_ai.usage.input_tokens": 1200,
        "gen_ai.usage.output_tokens": 34,
      },
    }),
    span("t", {
      kind: "tool",
      name: "execute_tool bash",
      startedAt: now,
      endedAt: now,
      ok: false,
      attributes: { "error.type": "exit", "process.exit.code": 2 },
    }),
  ],
  "trace-2": [
    span("root", {
      parentId: null,
      startedAt: now,
      endedAt: now,
      attributes: {
        "gen_ai.conversation.id": "0123456789abcdef",
        "eta.run.status": "aborted",
      },
    }),
  ],
};

const settings: DiagnosticsSettingsView = {
  export: { enabled: false, endpoint: "", logs: true, traces: true },
  headers: [],
};

const problems = (): ProblemGroup[] =>
  page === "clean" || !logs.some((item) => item.fingerprint === "refused")
    ? []
    : [
        {
          fingerprint: "refused",
          level: "error",
          source: "llm",
          message: "model refused",
          count: 2,
          firstAt: now - 998_000,
          lastAt: now - 996_000,
        },
      ];

let release = () => {};
const held = new Promise<void>((resolve) => {
  release = resolve;
});

function Fixture() {
  const host = createHost();
  const asked = signal("");
  const reads = signal(0);
  const status = (): DiagnosticsStatus => ({
    lastLogId: Math.max(0, ...logs.map((item) => item.id)),
    lastSpanId: 2,
    errors: 1,
    bytes: 2048,
    keepDays: 14,
    export: { sentAt: null, error: "HTTP 503", pending: 7 },
  });
  const push = () =>
    host.state.update((state) => ({
      ...state,
      targets: {
        ...state.targets,
        diagnostics: {
          version: 1,
          revisions: {},
          sections: {
            status: status(),
            settings: {
              export: { ...settings.export },
              headers: [...settings.headers],
            },
          },
        },
      },
    }));
  host.state.update((state) => ({
    ...state,
    status: "open",
    ops: page === "old" ? ["agents.list"] : ["diagnostics.logs"],
    targets: {
      agents: {
        version: 1,
        revisions: {},
        sections: {
          list: [{ id: "a-bo", name: "Bo" } as unknown as AgentView],
        },
      },
    },
  }));
  push();

  const methods: Record<string, (args: Record<string, unknown>) => unknown> = {
    logs(args) {
      const query = args as LogQuery;
      const found = logs.filter(
        (item) =>
          LOG_LEVELS.indexOf(item.level) >=
            LOG_LEVELS.indexOf(query.level ?? "debug") &&
          item.message.includes(query.search ?? "") &&
          item.fingerprint === (query.fingerprint ?? item.fingerprint) &&
          item.id < (query.before ?? Number.MAX_SAFE_INTEGER),
      );
      const limit = query.limit ?? 100;
      return { entries: found.slice(0, limit), more: found.length > limit };
    },
    problems,
    runs: () => ({ runs: logs.length ? runs : [], more: false }),
    trace: ({ traceId }) => ({
      spans: traces[String(traceId)] ?? [],
      logs: logs.filter((item) => item.traceId === traceId),
    }),
    report: () => ({ text: "eta report" }),
    clear() {
      logs = [];
      return {};
    },
    setExport(args) {
      const next = { ...settings.export, ...args };
      if (next.endpoint !== "" && !URL.canParse(next.endpoint))
        throw new Error("invalid_endpoint: not an address");
      if (
        next.endpoint === "" ||
        (settings.export.endpoint !== "" &&
          new URL(next.endpoint).origin !==
            new URL(settings.export.endpoint).origin)
      )
        settings.headers = [];
      settings.export = next;
      return next;
    },
    setHeader({ name, value }) {
      if (settings.export.endpoint === "")
        throw new Error("invalid_endpoint: not an address");
      const key = String(name).toLowerCase();
      settings.headers = settings.headers.filter((item) => item !== key);
      if (value !== null) settings.headers.push(key);
      return { headers: settings.headers };
    },
    testExport: () => ({ ok: false, error: "HTTP 401" }),
  };
  const stub = Object.assign(host, {
    call: async (
      _target: string,
      method: string,
      args: Record<string, unknown>,
    ) => {
      const result = methods[method]!(args);
      if (page === "held" && args.search === "slow") {
        asked.set("search held");
        await held;
        asked.set("search answered");
      }
      if (method === "logs") reads.update((count) => count + 1);
      push();
      return result;
    },
  });
  return (
    <ElementPicking.Provider value={createElementPicker()}>
      <Host.Provider value={stub}>
        <View style={{ flex: 1 }}>
          <View
            role="button"
            accessibilityLabel="Log one more"
            onPress={() => {
              const id = logs[0]!.id + 1;
              logs = [entry(id, { message: "just now" }), ...logs];
              push();
            }}
          >
            <Text>{`${reads()} reads`}</Text>
          </View>
          <View
            role="button"
            accessibilityLabel="Answer the held search"
            onPress={() => release()}
          >
            <Text>{asked()}</Text>
          </View>
          <DiagnosticsSettings
            layout={windowSize().width < 600 ? "phone" : "desktop"}
            onBack={() => {}}
          />
        </View>
      </Host.Provider>
    </ElementPicking.Provider>
  );
}
mount(() => <Fixture />);

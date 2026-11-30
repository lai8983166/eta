import type { AcpAgentView, AcpTestResult } from "./acp";
import type { PromptImage } from "./operations";
import type { MachinePlaceOp, MachinePlaceReply } from "./places/types";
import type {
  AgentRuntimeAccount,
  AgentRuntimeInfo,
  ProcessStep,
  ToolActivity,
} from "./product";

/**
 * The link between the primary and a machine that runs the daemon.
 *
 * One outbound WebSocket, dialed by the daemon, carrying three kinds of traffic in a JSON
 * envelope:
 *
 * - `pipe`: the eta wire protocol. The daemon is a pipe server (it hosts the sessions that run on
 *   its machine) and the primary is its client, so frames go primary to daemon as client frames
 *   (call, subscribe, unsubscribe) and daemon to primary as server frames (hello, reply, state,
 *   event, error). Nothing here knows what those frames say.
 * - `svc`: calls the other way round, which the primary answers. The daemon has no provider keys,
 *   no database and no product plugins, so it asks the primary to generate with a model, to run
 *   a product tool, and to hear about a question. A call has an id, may stream events back, may
 *   be cancelled, and is never replayed: a call cut by a lost link fails as an unknown outcome.
 * - `ctl`: the link itself: who you are talking to, whether the machine has been approved, and
 *   heartbeats.
 *
 * Everything is bounded: a frame, the calls in flight, how long a call may take, how long the
 * other side may be silent.
 */

/** Where a daemon dials, and where it trades an install code for a credential. */
export const LINK_PATH = "/machines/connect";
export const ENROLL_PATH = "/machines/enroll";
/**
 * Where a daemon fetches its build from the primary: `<path>/<platform>`, with its device
 * credential, as on the link. A primary that has the builds on its own disk (run from source, or
 * installed from a checkout) serves them here. A released host does not carry them: it names the
 * release's file in `upgrade` and the daemon fetches that itself. A daemon too old to know that
 * still asks here, and the released host then fetches the file for it.
 */
export const DAEMON_DOWNLOAD_PATH = "/machines/daemon";
/**
 * What a new machine runs to install itself: `curl -fsSL <primary>/machines/install.sh?code=<code> | sh`.
 * The script fetches the build from the host's release, or from `INSTALL_DOWNLOAD_PATH/<platform>?code=<code>`
 * when the host has the builds on its own disk; both paths answer only while the install code is
 * good, and neither uses it up (registering does).
 */
export const INSTALL_SCRIPT_PATH = "/machines/install.sh";
export const INSTALL_DOWNLOAD_PATH = "/machines/install";

/**
 * The link's own version: what both sides must agree on to talk at all. It moves only when a
 * change would break an older peer; a daemon that reports none speaks version 1.
 */
export const LINK_PROTOCOL = 1;

/** A daemon's platform, as `<os>-<arch>` in Node's spelling: `linux-x64`, `darwin-arm64`. */
export type DaemonPlatform = `${string}-${string}`;

/**
 * How a daemon was started, which decides whether it can replace itself: only a compiled binary
 * that a service manager brings back up after it exits can.
 */
export type DaemonInstall = "service" | "binary" | "source";

export const LINK_LIMITS = {
  /** The largest text frame either side accepts, in bytes. */
  maxFrameBytes: 8 * 1024 * 1024,
  /** Target payload size of each chunk envelope (`data` bytes) when splitting oversized envelopes. */
  chunkBytes: 4 * 1024 * 1024,
  /** The largest logical envelope either side will send or reassemble across chunks, in bytes. */
  maxMessageBytes: 64 * 1024 * 1024,
  /** Maximum number of concurrent inbound chunked envelopes being reassembled. */
  maxInFlightChunks: 8,
  /** Calls one side will have running for the other at once. */
  maxInFlight: 64,
  /** How long an ordinary call may take. */
  callTimeoutMs: 30_000,
  /** How long a run (a whole turn on the daemon) may take. */
  runTimeoutMs: 2 * 60 * 60 * 1000,
  /** How often the daemon speaks when nothing else does. */
  heartbeatMs: 15_000,
  /** How long either side waits in silence before it calls the link dead. */
  silenceMs: 45_000,
} as const;

/** WebSocket close codes this link uses (4000 to 4999 are free for applications). */
export const LINK_CLOSE = {
  tooBig: 1009,
  /** A newer connection from the same device took this one's place. */
  superseded: 4001,
  /** The device was revoked. */
  revoked: 4003,
  /** The other side went silent. */
  silent: 4004,
  /** The protocol was broken. */
  protocol: 4005,
} as const;

export type LinkEnvelope =
  | { ch: "pipe"; frame: unknown }
  | { ch: "svc"; msg: SvcMessage }
  | { ch: "ctl"; msg: CtlMessage }
  | { ch: "chunk"; id: string; index: number; total: number; data: string };

export type SvcMessage =
  | { op: "call"; id: string; method: string; params?: unknown }
  | { op: "event"; id: string; event: unknown }
  | { op: "reply"; id: string; ok: true; result?: unknown }
  | { op: "reply"; id: string; ok: false; error: string }
  | { op: "cancel"; id: string }
  | { op: "notify"; method: string; params?: unknown };

export type CtlMessage =
  /** From the primary, first: which machine this is, which connection, and whether it is in. */
  | {
      op: "welcome";
      machineId: string;
      epoch: number;
      status: "pending" | "approved";
      chunked?: boolean;
      maxMessageBytes?: number;
    }
  /** From the primary, once a pending machine has been approved. */
  | { op: "approved" }
  | { op: "ping" }
  | { op: "pong" };

/** What a daemon says about itself when it enrols. */
export interface EnrollRequest {
  code: string;
  /** SHA-256 of the device secret, lowercase hex: the fingerprint both sides show. */
  fingerprint: string;
  hostname: string;
  home: string;
  os: string;
}
export interface EnrollResponse {
  machineId: string;
}

/** The facts a machine reports about itself. */
export interface MachineFacts {
  hostname: string;
  home: string;
  os: string;
  /** The daemon's build: equal to the primary's daemon build when it is current. */
  version: string;
  /** `LINK_PROTOCOL` as the daemon knows it; absent on daemons older than the field (1). */
  protocol?: number;
  platform?: DaemonPlatform;
  install?: DaemonInstall;
  chunked?: boolean;
  maxMessageBytes?: number;
}

/**
 * What the daemon can be asked over the pipe, beyond the `sessions.*` actions every eta server
 * has: `machine.<action>` calls. They are quick ones. The pipe applies a connection's frames in
 * order, so anything that can take long (a run, a script) is a `svc` call instead
 * (`DaemonServiceParams`), which runs alongside.
 */
export interface MachineActionArgs {
  info: Record<string, never>;
  /**
   * Bring the session of one agent in a conversation in line with the agent, creating it when
   * `session` is not given. The agent's words, the tools it has and the model it uses are the
   * primary's, so they come with the call.
   */
  open: OpenSessionArgs;
  /** Tell the daemon about models it may be asked to switch to (definitions, no credentials). */
  catalog: { models: ModelSpec[] };
  /** What the session is configured with now. */
  config: { session: string };
  /** How far the session's journal has got: what its next run writes comes after this. */
  lastSeq: { session: string };
  /** Which of these commands are on the machine's PATH (what plugins say they need). */
  which: { commands: string[] };
  /** Which plugin contents the machine does not keep yet. */
  pluginHave: { hashes: string[] };
  /** Some of a plugin's files; `done` says that was the last of them. */
  pluginPut: { hash: string; files: PluginFileChunk[]; done: boolean };
}
export interface MachineActionResults {
  info: MachineFacts;
  open: { session: string };
  catalog: Record<string, never>;
  /**
   * `input` is what the session's own model layer says the configured model takes (an eta
   * session's provider catalogue, a runtime session's runtime catalogue; an undeclared input
   * counts as text-only, the way the request model defaults it). `null` when the layer resolves
   * no such model, and daemons older than the field omit it — the caller falls back to its own
   * catalogue either way.
   */
  config: {
    model: string | undefined;
    thinkingLevel: string;
    input?: readonly string[] | null;
  };
  lastSeq: { seq: number };
  which: { found: string[] };
  pluginHave: { missing: string[] };
  pluginPut: Record<string, never>;
}

/** A daemon build as a release publishes it: the executable gzipped, and what the file must be. */
export interface DaemonAsset {
  url: string;
  sha256: string;
  size: number;
}

/** What the primary asks of the daemon that may take a while (`svc` calls). */
export interface DaemonServiceParams {
  skillFiles: import("./skill-files").SkillFileRequest;
  /** Give the session some words as its next run and wait until it is quiet. */
  run: {
    session: string;
    text: string;
    images?: PromptImage[];
    /** Stream low-frequency liveness events back while the run is in flight. */
    activity?: boolean;
  };
  /** Run a script on the machine, the way the SSH transport does. */
  exec: { script: string; inputBase64?: string; timeoutMs?: number };
  /**
   * Replace yourself with this build: fetch it, check it is these bytes (`sha256` is the
   * executable's) and that it runs and says this version, swap it in keeping the old one, and exit
   * for the service manager to start the new one. A daemon that cannot (not a service, not a
   * compiled binary) refuses.
   *
   * With `asset` the build is a file of the primary's release, gzipped: the daemon fetches that
   * address itself, with no credential, and checks the file before unpacking it. Without, it
   * fetches the executable from the primary, `DAEMON_DOWNLOAD_PATH/<platform>`.
   */
  upgrade: { version: string; sha256: string; asset?: DaemonAsset };
  /** The external agent runtimes this machine has, with their models; `fresh` asks them again. */
  runtimes: { fresh?: boolean };
  /** One of this machine's runtimes' sign-in and plan usage, as it reports them. */
  runtimeAccount: { runtime: string };
  /**
   * The ACP agents in this machine's own `~/.eta/acp.json`, as the settings page shows them: as
   * known now, or (`settled`) once every look under way has finished. A file that cannot be read
   * whole is an error saying so.
   */
  acpList: { settled?: boolean };
  /**
   * Add (no `previousId`), change or rename an ACP agent in this machine's file. Whether an agent
   * still runs on the old id is the primary's to check first; the daemon does not know agents.
   */
  acpSave: { agent: unknown; previousId?: string };
  acpDelete: { id: string };
  /** Start a configuration here, saved or not, and shake hands. */
  acpTest: { agent: unknown };
  /**
   * Answer a question about this machine's directories with `@eta/places`, the code the primary
   * runs for its own. A clone streams its progress as events and stops when the call is cancelled.
   */
  places: MachinePlaceOp;
}

/** Evidence that a remote run is alive, streamed while it is in flight. */
export interface DaemonRunEvent {
  kind: "tool-start" | "tool-update" | "tool-end" | "message";
}

export interface DaemonServiceResults {
  skillFiles: import("./skill-files").SkillFileResult;
  run: RunOutcome;
  upgrade: { ok: true } | { ok: false; reason: string };
  runtimes: { runtimes: AgentRuntimeInfo[] };
  runtimeAccount: AgentRuntimeAccount;
  acpList: { agents: AcpAgentView[] };
  acpSave: AcpAgentView;
  acpDelete: Record<string, never>;
  acpTest: AcpTestResult;
  places: MachinePlaceReply;
  exec: {
    code: number;
    stdout: string;
    stderr: string;
    timedOut?: boolean;
    aborted?: boolean;
  };
}

/** A tool the primary offers a remote session; the daemon registers one that calls back. */
export interface ToolSpec {
  name: string;
  description?: string;
  /** A JSON schema. */
  parameters: unknown;
}

/** A model, as the daemon needs to know it: nothing that reaches a provider. */
export type ModelSpec = Record<string, unknown> & {
  id: string;
  provider: string;
  /** What the model was asked for by, when that is not its own name (a placeholder, an alias). */
  lookup?: { provider: string; id: string };
};

/** A piece of one file of a plugin, base64 to fit a frame; `append` continues the file. */
export interface PluginFileChunk {
  path: string;
  executable: boolean;
  append: boolean;
  base64: string;
}

/** One MCP server as a session's runtime attaches it (oar's `McpServer`). */
export type SessionMcpServer =
  | {
      name: string;
      command: string;
      args?: string[];
      env?: Record<string, string>;
    }
  | {
      name: string;
      type: "http";
      url: string;
      headers?: Record<string, string>;
    };

/**
 * A plugin a session is opened with, in a copy the machine already keeps. `servers` is what its MCP
 * servers are given, by server; it stays in the daemon's memory and reaches them as they start.
 */
export interface OpenedPlugin {
  name: string;
  hash: string;
  servers: Record<
    string,
    { env?: Record<string, string>; headers?: Record<string, string> }
  >;
}

/** A value to take out of what a session keeps and what it sends to a model. */
export interface Redaction {
  value: string;
  /** What stands in its place. */
  label: string;
}

export interface OpenSessionArgs {
  /** Reopen this session; absent means make a new one. */
  session?: string;
  cwd: string;
  title: string;
  agentId: string;
  conversationId: string;
  /**
   * The external runtime the session runs on (`claude`, `codex`, ...), on the daemon's machine;
   * absent means eta's own loop. A session on another runtime than this is made again.
   */
  runtime?: string;
  /** `provider:modelId` (`runtime:modelId` on an external runtime). */
  model?: string;
  thinkingLevel?: string;
  persona?: string;
  /** Who the agent is and what it was told; the daemon puts it in the platform section. */
  agentPrompt: string;
  /** What the prompt and persona were read from; a session opened with another is reopened. */
  stamp: string;
  /** The persona cards the user keeps on the primary; the daemon has its own and builtin ones. */
  personaCards?: { id: string; name: string; content: string }[];
  /** The model's definition, so the daemon can resolve it without a catalog. */
  modelSpec?: ModelSpec;
  tools: ToolSpec[];
  /** The plugins the agent has that can run, sent ahead with `pluginPut`. */
  plugins?: OpenedPlugin[];
  /**
   * More MCP servers for a session on an external runtime, as the runtime takes them: the agent's
   * ready Composio toolkits, which are no files and so are no `plugins`. A header here is a
   * secret, and stays in the daemon's memory like a plugin's. The daemon attaches them after the
   * plugins' servers and leaves out one whose name is taken. Absent from a primary that does not
   * send them; a daemon that does not know the field ignores it.
   */
  mcpServers?: SessionMcpServer[];
  /** The secrets a session on eta's own loop must not pass on; kept in memory. */
  redactions?: Redaction[];
  /**
   * The primary's akhook layers, as text: rules the daemon applies after its own user and project
   * files, which cannot disable or replace them. Sent with every open, so a change reaches a
   * session that is already there at its next wake.
   */
  akhook?: { name: string; text: string }[];
}

export interface RunOutcome {
  status: "completed" | "aborted" | "failed";
  error?: string;
  /** The provider or host's classified failure, when the run had one. */
  failure?: RunFailureView | undefined;
  text: string;
  thinking: string;
  /** The tool calls the run made, shortened for the reply's row; absent when there were none. */
  activity?: ToolActivity[];
  /** Its thoughts, words and calls in order; absent from a daemon too old to say. */
  process?: ProcessStep[];
  /**
   * What each assistant message of the run used, as its transcript tells it: only for a session on
   * an external runtime (Claude Code, Codex, an ACP agent), whose requests never pass through the
   * host's model layer. A session on eta's own loop is counted there instead, so it leaves this
   * out, and so does a daemon too old to say.
   */
  usage?: RunMessageUsage[];
}

/** One assistant message's tokens, as its runtime reported them. */
export interface RunMessageUsage {
  /** When the message was written. */
  at: number;
  provider: string;
  /** The model that answered, as the runtime reported it (not the one asked for). */
  model: string;
  /** Null when the runtime reported no tokens for it: not a count of zero. */
  tokens: TokenCounts | null;
}

/** Tokens, split the way eta counts them: cache reads and writes beside `input`, not in it. */
export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** A subset of `output`; absent when the runtime gives no reasoning breakdown. */
  reasoning?: number;
}

export interface RunFailureView {
  code: string;
  provider?: string | undefined;
  modelId?: string | undefined;
  httpStatus?: number | undefined;
  providerMessage?: string | undefined;
  attempt: number;
  retryable: boolean;
  remedy?: string | undefined;
}

/** What the daemon asks of the primary (`svc` calls). */
export interface ServiceMethodParams {
  /** Generate. Streams the provider's events back; the reply is the final message. */
  "model.stream": {
    session: string;
    model: { provider: string; id: string };
    context: unknown;
    options?: Record<string, unknown>;
  };
  /** Run one of the primary's tools for a session. */
  "tool.call": {
    session: string;
    name: string;
    toolCallId: string;
    args: unknown;
  };
  /** Does the user want to be asked before this tool runs? */
  "tool.gate": { session: string; name: string };
  /**
   * Read, write or forget a piece of an MCP server's OAuth state. The credentials are the
   * primary's, one set per server URL (`serverKey` is a hash of it); a daemon refreshing a token
   * saves it here. A login's PKCE verifier is not relayed: signing in is the primary's.
   */
  "mcp.credential": McpCredentialCall;
}

/** The pieces of OAuth state a daemon may ask for. */
export type McpRelayedKind = "tokens" | "clientInformation" | "discoveryState";

export type McpCredentialCall =
  | { op: "get"; serverKey: string; kind: McpRelayedKind }
  | { op: "set"; serverKey: string; kind: McpRelayedKind; value: unknown }
  | { op: "delete"; serverKey: string; kind: McpRelayedKind };

/** What the daemon tells the primary without waiting (`svc` notifications). */
export interface ServiceNotifyParams {
  "ask.observe": {
    session: string;
    action: "asked" | "answered" | "canceled" | "expired";
    payload: unknown;
  };
}

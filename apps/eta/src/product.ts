import type { AssistantMessage } from "@earendil-works/pi-ai";
/**
 * The product: the stores, the engine, and the plugins that put them on the wire.
 *
 * It is made before the server (the engine's hooks are options of `assembleServer`) and mounted
 * on it afterwards: the plugins need the server's wire and its session host, which only exist
 * then. Between the two, the replies a dead process left in flight are failed, so nothing a client
 * is ever shown says `working` without something working.
 */
import type {
  AgentRuntimeAccount,
  AgentRuntimeInfo,
  MessageView,
  PrivateNetworkConfig,
  RoutinesStatus,
} from "@eta/client-contracts";
import type { McpHostOptions } from "@eta/daemon";
import type { Places } from "@eta/places";
import type { AcpRuntimes } from "@eta/runtime-acp";
import type {
  AssembledServer,
  RemoteSessions,
  RuntimeExtras,
  SessionMeta,
  WebSocketEndpoint,
  WireService,
} from "@eta/server";
import type { Database } from "bun:sqlite";
import type { SiteLimits } from "./artifacts/files";
import type { ChannelFile } from "./channels/adapter";
import type { PromptIn } from "./channels/decisions";
import type { ChannelFetch } from "./channels/service";
import type { StoredTarget } from "./channels/store";
import type { DiagnosticsStore } from "./diagnostics/store";
import type { DaemonBuilds } from "./machines/builds";
import type { SshRunner } from "./machines/install";
import type { MachineRecord } from "./machines/store";
import type { Tailscale } from "./machines/tailscale";
import type { FileWatchFn, FileWatchFs } from "./routines/file-watch-triggers";
import type { RssFetch } from "./routines/rss-triggers";
import type { WebMonitorFetch } from "./routines/web-monitor-triggers";
import type { SessionHooks } from "./session-hooks";
import type { TaskRecord } from "./tasks/store";
import type { UpgradePluginOptions } from "./upgrade/plugin";
import type { WebOptions } from "./web/service";
import { readFile } from "node:fs/promises";
import { arch, homedir, hostname, platform, release } from "node:os";
import { join } from "node:path";
import { kernelOn, thinkingLevelsFor } from "@eta/core";
import { parseModelId, peerAddressOf, redactionMiddleware } from "@eta/server";
import { acpPlugin } from "./acp/plugin";
import { AcpService } from "./acp/service";
import { deleteAgent } from "./agents/delete";
import { ensureHome } from "./agents/home";
import { agentsPlugin } from "./agents/plugin";
import { AgentStore } from "./agents/store";
import { approvalMiddleware } from "./approval-middleware";
import { loadKey } from "./artifacts/capability";
import { DEFAULT_LIMITS } from "./artifacts/files";
import { KINDS } from "./artifacts/kinds";
import { artifactsPlugin } from "./artifacts/plugin";
import { createArtifactRoutes } from "./artifacts/routes";
import { ArtifactService } from "./artifacts/service";
import { ArtifactStore } from "./artifacts/store";
import { artifactSessionTools } from "./artifacts/tools";
import { CaptainAudit } from "./captain/audit";
import { CaptainMemory } from "./captain/memory";
import { repairCaptainToolPin } from "./captain/pin";
import { captainPlugin } from "./captain/plugin";
import { CAPTAIN_KIND } from "./captain/policy";
import { redactToolResult } from "./captain/redact";
import { CaptainService } from "./captain/service";
import { CaptainStore } from "./captain/store";
import { CaptainSupervisor } from "./captain/supervisor";
import { captainSessionTools } from "./captain/tools";
import { createDecisions } from "./channels/decisions";
import { channelsPlugin } from "./channels/plugin";
import { ChannelService } from "./channels/service";
import { ChannelStore } from "./channels/store";
import { createTelegramAdapter } from "./channels/telegram";
import { createWeixinAdapter } from "./channels/weixin";
import {
  AttachmentStore,
  createAttachmentRoutes,
} from "./conversations/attachments";
import {
  combineRunHooks,
  Engine,
  RESTART_STOP_NOTE,
  RESTART_TEXT,
} from "./conversations/engine";
import { groupPolicy } from "./conversations/group-policy";
import { createGroup, groupNamed } from "./conversations/groups";
import { conversationsPlugin } from "./conversations/plugin";
import { ConversationPolicies } from "./conversations/policy";
import { ConversationStore } from "./conversations/store";
import { ConversationTargets } from "./conversations/targets";
import { Timeline } from "./conversations/timeline";
import { EncryptedCredentialTable } from "./credentials/table";
import { linkEntry } from "./diagnostics/events";
import { Exporter } from "./diagnostics/exporter";
import { diagnosticsPlugin } from "./diagnostics/plugin";
import { hostSecrets } from "./diagnostics/secrets";
import { runTracer } from "./diagnostics/tracer";
import { Inbox } from "./inbox/inbox";
import { inboxPlugin } from "./inbox/plugin";
import { InteractionStore } from "./inbox/store";
import { MachineHub } from "./machines/hub";
import { sshRunner } from "./machines/install";
import { SessionMirrors } from "./machines/mirror";
import { machinesPlugin } from "./machines/plugin";
import { RemotePlace } from "./machines/remote-place";
import { RemoteSessionsRouter } from "./machines/remote-sessions";
import { previewRemoveMachine, removeMachine } from "./machines/remove";
import { serveLink } from "./machines/service";
import { transportOn } from "./machines/shell";
import { MachineStore } from "./machines/store";
import { mcpPlugin } from "./mcp/plugin";
import { McpService } from "./mcp/service";
import { MachinePlaces, wireFailure } from "./places/on-machine";
import { placesPlugin } from "./places/plugin";
import { PlaceStore } from "./places/store";
import { Composio } from "./plugins/composio";
import { ComposioTriggerProvider } from "./plugins/composio-triggers";
import { githubProxy } from "./plugins/git";
import { IconCache } from "./plugins/icon-cache";
import { Market, PROXY_KEY } from "./plugins/market";
import { CatalogCache } from "./plugins/market-cache";
import { pluginsPlugin } from "./plugins/plugin";
import { Plugins } from "./plugins/service";
import { pluginSessionTools } from "./plugins/tools";
import { projectsPlugin } from "./projects/plugin";
import { ProjectStore } from "./projects/store";
import {
  EtaEventBus,
  EtaEventsTriggerProvider,
  TASK_RUN_FINISHED_TRIGGER,
  TASK_STATUS_CHANGED_TRIGGER,
} from "./routines/eta-events-triggers";
import { FileWatchTriggerProvider } from "./routines/file-watch-triggers";
import { routinesPlugin } from "./routines/plugin";
import { RssTriggerProvider } from "./routines/rss-triggers";
import { INTERRUPTED, RoutineRunner } from "./routines/runner";
import { Scheduler } from "./routines/scheduler";
import { RoutineService } from "./routines/service";
import { RoutineStore } from "./routines/store";
import { TriggerHub } from "./routines/triggers";
import { WebMonitorTriggerProvider } from "./routines/web-monitor-triggers";
import { WebhookTriggerProvider } from "./routines/webhook-triggers";
import { loadSecretKey } from "./secret";
import { combineSessionHooks } from "./session-hooks";
import { conversationOf, ownerOf, sessionKeyOf } from "./session-owner";
import { SettingStore } from "./settings/store";
import { skillFilesPlugin } from "./skills/plugin";
import { SkillFileService } from "./skills/service";
import { boardSettings, TaskArchiver } from "./tasks/archiver";
import { TaskAsks } from "./tasks/asks";
import { TaskBoard } from "./tasks/board";
import { TaskCards } from "./tasks/cards";
import { TaskDraftExpirer } from "./tasks/draft-timeout";
import { tasksPlugin } from "./tasks/plugin";
import { TaskRunner } from "./tasks/runner";
import { TaskRunStore } from "./tasks/runs";
import { TaskSteps } from "./tasks/steps";
import { executorOf, TaskStore } from "./tasks/store";
import { taskSessionTools } from "./tasks/tools";
import { TaskUsageStore } from "./tasks/usage";
import { workspaceChooser } from "./tasks/workspace";
import { busyAgents } from "./upgrade/database";
import { upgradePlugin, upgradeRoutes, upstreamOf } from "./upgrade/plugin";
import { usagePlugin } from "./usage/plugin";
import { entryOf } from "./usage/recorder";
import { UsageStore } from "./usage/store";
import { VERSION, VERSION_LINE } from "./version";
import { Web } from "./web/service";
import { webSessionTools } from "./web/tools";
import { widgetSessionTools } from "./widget/tools";

/** What a test sets to move time by hand; a real host leaves all of it alone. */
export interface RoutinesOptions {
  /** The clock, in epoch milliseconds. Everything the routines record or compute reads it. */
  now?: () => number;
  /** How long a run may take. */
  timeoutMs?: number;
  /** How long a revision of a brief from feedback may take. */
  reviseTimeoutMs?: number;
  /** False leaves the timer off, and the scheduler looks at the clock only when told to. */
  timer?: boolean;
  /** Coalescing delay in milliseconds before draining new trigger events. */
  coalesceMs?: number;
  /** Retention window for buffered trigger events while Captain or the routine slot is busy. */
  eventTtlMs?: number;
  /** Per-routine backlog limit for pending trigger events. */
  maxPendingPerRoutine?: number;
  /** Maximum events merged into a single routine run prompt. */
  maxBatch?: number;
}

/** Test-only overrides for `Composio` REST/WebSocket trigger integration. */
export interface ComposioTuning {
  baseUrl?: string | undefined;
  pusherUrl?: string | undefined;
  timeoutMs?: number | undefined;
  maxBytes?: number | undefined;
  now?: (() => number) | undefined;
  catalogTtlMs?: number | undefined;
  activityTimeoutMs?: number | undefined;
  pongTimeoutMs?: number | undefined;
  chunkTimeoutMs?: number | undefined;
  reconnectBaseMs?: number | undefined;
  reconnectMaxMs?: number | undefined;
  webSocket?: typeof WebSocket | undefined;
}

/** Test-only overrides for `RssTriggerProvider` polling and HTTP transport. */
export interface RssTuning {
  fetch?: RssFetch | undefined;
  allowPrivateNetwork?: boolean | undefined;
  timeoutMs?: number | undefined;
  maxBytes?: number | undefined;
  now?: (() => number) | undefined;
  timer?: boolean | undefined;
  backoffBaseMs?: number | undefined;
  backoffMaxMs?: number | undefined;
}

/** Test-only overrides for the chat channels' HTTP transport and readers. */
export interface ChannelsTuning {
  fetch?: ChannelFetch | undefined;
  /** Another server in place of Telegram's. */
  apiBase?: string | undefined;
  /** Deadlines of the WeChat reader: its long poll, and the first check of a token. */
  weixin?: { longPollMs?: number | undefined; probeMs?: number | undefined };
  /** The deadline of one request of a WeChat QR login. */
  weixinLoginPollMs?: number | undefined;
  allowPrivateNetwork?: boolean | undefined;
  timeoutMs?: number | undefined;
  now?: (() => number) | undefined;
  timer?: boolean | undefined;
  backoffBaseMs?: number | undefined;
  backoffMaxMs?: number | undefined;
  longPollSeconds?: number | undefined;
}

/** Test-only overrides for `WebhookTriggerProvider` inbound limits and clock. */
export interface WebhookTuning {
  now?: (() => number) | undefined;
  maxBodyBytes?: number | undefined;
  rateLimitMax?: number | undefined;
  rateLimitWindowMs?: number | undefined;
}

/** Test-only overrides for `WebMonitorTriggerProvider` polling and HTTP transport. */
export interface WebMonitorTuning {
  fetch?: WebMonitorFetch | undefined;
  allowPrivateNetwork?: boolean | undefined;
  timeoutMs?: number | undefined;
  maxBytes?: number | undefined;
  now?: (() => number) | undefined;
  timer?: boolean | undefined;
  backoffBaseMs?: number | undefined;
  backoffMaxMs?: number | undefined;
}

/** Test-only overrides for `FileWatchTriggerProvider` filesystem watching and fallback polling. */
export interface FileWatchTuning {
  now?: (() => number) | undefined;
  timer?: boolean | undefined;
  home?: string | undefined;
  platform?: NodeJS.Platform | undefined;
  maxFiles?: number | undefined;
  watch?: FileWatchFn | false | undefined;
  fs?: FileWatchFs | undefined;
  backoffBaseMs?: number | undefined;
  backoffMaxMs?: number | undefined;
}

/** What a test sets to move a reply's stop along; a real host leaves it alone. */
export interface RepliesOptions {
  /** How long a run told to stop has before its reply is stopped without it (5 seconds). */
  stopGraceMs?: number;
}

/** What a test sets to keep tasks from running; a real host leaves all of it alone. */
export interface TasksOptions {
  /** How long the agent that made a task has to answer its executor's question before the user is asked. */
  askTimeoutMs?: number;
  /** False keeps the runner from taking runs: a task is made and confirmed, and nothing starts. */
  runs?: boolean;
}

export interface Product {
  readonly engine: Engine;
  /** The task board: what a test makes tasks with, since only agents' tools do in use. */
  readonly board: TaskBoard;
  /** What puts quiet finished tasks away; `sweep()` for a test whose timer is off. */
  readonly archiver: TaskArchiver;
  readonly draftExpirer: TaskDraftExpirer;
  /** Sends the log and the runs' timings to the user's collector. */
  readonly exporter: Exporter;
  /** The links to other machines. */
  readonly hub: MachineHub;
  /** El Capitan's product service and its supervisor. */
  readonly captain: CaptainService;
  readonly captainSupervisor: CaptainSupervisor;
  /** The chat channels; `tick()` runs one round of their readers. */
  readonly channels: ChannelService;
  /** The routines' clock; `tick()` makes it look. */
  readonly scheduler: Scheduler;
  /** The routines: their rows and rules (`service.store`), trigger hub, and the runs Captain does. */
  readonly routines: {
    readonly store: RoutineStore;
    readonly runner: RoutineRunner;
    readonly service: RoutineService;
    readonly triggers: TriggerHub;
  };
  /** Every feature's per-session hooks, combined into the one set the session manager takes. */
  readonly sessionHooks: Required<SessionHooks>;
  /** Whether long-term/project memory is enabled for a session. */
  readonly memoryEnabledFor: (meta: SessionMeta) => boolean;
  /** The versioned base system prompt Captain can manage. */
  readonly baseSystemPromptFor: () => string;
  /** Count a model request that ended; the server tells it for every session it holds. */
  readonly generated: (meta: SessionMeta, message: AssistantMessage) => void;
  /** Mount the plugins on an assembled server; resolves when every one of them is in place. */
  mount: (server: AssembledServer) => Promise<void>;
  /** Skill directories an agent's sessions have beyond the ones found in their directories. */
  readonly skillDirsFor: (meta: SessionMeta) => readonly string[];
  /** What a session on an external runtime gets from the agent's plugins. */
  readonly runtimeExtrasFor: (meta: SessionMeta) => Promise<RuntimeExtras>;
  /** MCP on this machine (servers, credentials, sign-ins). */
  readonly mcp: McpService;
  /** The product's own HTTP routes (artifact pages, enrolling a machine); nothing for any other path. */
  fetch: (request: Request) => Promise<Response | undefined>;
  /** Where `sessions.*` actions for sessions on other machines go. */
  readonly remote: RemoteSessions;
  /** The product's own WebSocket routes: the link daemons dial. */
  readonly endpoints: readonly WebSocketEndpoint[];
  /**
   * What `web_fetch` may reach in private networks, from the config's `web.privateNetwork`
   * (undefined: nothing). Applied to the next fetch; a host without the web tools ignores it.
   */
  setPrivateNetwork: (privateNetwork: PrivateNetworkConfig | undefined) => void;
  /** Cut the links to other machines (the host is stopping). */
  close: () => Promise<void>;
}

/** What a test sets to run MCP against fakes; a real host leaves it alone. */
export interface McpTuning {
  fetch?: McpHostOptions["fetch"];
  manager?: McpHostOptions["manager"];
}

/** The plugins are applied a moment after they are mounted; this is how long to wait for that. */
const MOUNT_TIMEOUT_MS = 10_000;

export function createProduct(options: {
  db: Database;
  dataDir: string;
  /** The host's log and its runs' timings; whoever opened it closes it. */
  diagnostics: DiagnosticsStore;
  warn: (message: string) => void;
  /** The interface the host listens on, for the address a new machine is told to dial. */
  hostname?: string | undefined;
  /** The agent's home, where the user's own persona cards are. Defaults to the real one. */
  home?: string | undefined;
  /** The primary's directories (`@eta/places`); a test hands in one with a home of its own. */
  places?: Places | undefined;
  routines?: RoutinesOptions;
  tasks?: TasksOptions;
  replies?: RepliesOptions;
  /** Whether this product starts Captain; tests that are not about Captain leave it off. */
  captain?: boolean | undefined;
  /** Overrides of what a published site may hold. */
  artifactLimits?: Partial<SiteLimits> | undefined;
  /** The address the user's browser reaches the host at, for MCP sign-in callbacks. */
  publicUrl?: string | undefined;
  /** The token the gate asks for, when there is a gate. */
  accessToken?: string | undefined;
  /**
   * `web_fetch` and `web_search`, run in this process. Absent means neither tool; `{}` is both,
   * searching with the SearXNG the host runs itself where a prebuilt one exists.
   */
  web?: Omit<WebOptions, "warn"> | undefined;
  /** The external runtimes the primary machine has, with their models, for the agent editor. */
  runtimes?: ((fresh: boolean) => Promise<AgentRuntimeInfo[]>) | undefined;
  /** A runtime's sign-in and plan usage on the primary; undefined for one it does not have. */
  runtimeAccount?:
    | ((runtime: string) => Promise<AgentRuntimeAccount | undefined>)
    | undefined;
  /** The ACP agents this host runs (`~/.eta/acp.json`), for the `acp` target; absent has none. */
  acp?: AcpRuntimes | undefined;
  /**
   * Tailscale on this host: discovery of the tailnet's nodes, the address new machines dial, and
   * letting the user's own nodes in without a fingerprint. Absent means the tailnet is not used.
   */
  tailscale?: Tailscale | undefined;
  /** The daemon builds this primary carries: daemons are kept at them and installed from them. */
  daemonBuilds?: DaemonBuilds | undefined;
  /** How a daemon is put on another computer; the user's `ssh` by default (a test fakes it). */
  ssh?: SshRunner | undefined;
  /** What the update button works with, for a test; the host's own by default. */
  upgrade?: Partial<UpgradePluginOptions> | undefined;
  /**
   * MCP for this machine's sessions and the settings page is always on; this is a test's tuning
   * (the library's fetch, pointed at a fake authorization server, and its manager).
   */
  mcp?: McpTuning | undefined;
  /** Test tuning for Composio REST/WebSocket endpoints. */
  composio?: ComposioTuning | undefined;
  /** Test tuning for built-in RSS / Atom / JSON Feed polling triggers. */
  rss?: RssTuning | undefined;
  /** Test tuning for the chat channels. */
  channels?: ChannelsTuning | undefined;
  /** Test tuning for built-in inbound webhook triggers. */
  webhook?: WebhookTuning | undefined;
  /** Test tuning for built-in webpage / JSON API change-monitoring triggers. */
  webMonitor?: WebMonitorTuning | undefined;
  /** Test tuning for built-in local file & directory change-monitoring triggers. */
  fileWatch?: FileWatchTuning | undefined;
}): Product {
  const { db, dataDir, diagnostics, warn } = options;
  const captainOn = options.captain !== false;
  const agents = new AgentStore(db);
  const machines = new MachineStore(db);
  const projects = new ProjectStore(db);
  const conversations = new ConversationStore(db);
  // The kinds of conversation: the group is the conversations module's own; Captain registers its
  // own when its plugin starts (`captain/policy.ts`).
  const policies = new ConversationPolicies([
    groupPolicy({ agents, conversations }),
  ]);
  const timeline = new Timeline(db);
  let wire: WireService | undefined;

  // This computer is a machine like any other, and the first thing a project can name.
  machines.ensurePrimary({ name: hostname(), home: homedir(), os: platform() });
  // Nothing is connected yet: a daemon that was online when the last process stopped is not.
  machines.markDaemonsOffline();
  // Nothing is running yet, so whatever the last process left in flight cannot be, and no
  // question it asked can still be answered.
  timeline.failInterrupted(RESTART_TEXT, RESTART_STOP_NOTE);
  // And a message whose lane was in that run is not waiting for anything any more.
  timeline.releaseHeld();
  const interactions = new InteractionStore(db);
  interactions.expirePending();
  // Settled questions are kept for 30 days, like usage; the ones just expired above are new.
  interactions.prune();
  // Usage is kept for 30 days; what is older goes now, and again once a day while the host runs.
  const usage = new UsageStore(db);
  usage.prune();

  let captainChangeObserver: (() => void) | undefined;

  /** Say that product state moved, to whoever is looking at it. */
  const changed = (touched?: readonly string[] | "all"): void => {
    captainChangeObserver?.();
    if (wire === undefined) return;
    // `mcp` lists each agent's servers, so it moves with the agents.
    for (const target of [
      "agents",
      "machines",
      "projects",
      "conversations",
      "plugins",
      "mcp",
      "places",
    ])
      wire.pushNow(target);
    // Captain's identity, pauses, operations, settings and assignment summaries are product
    // state too. A mutation from the sidebar must not wait for the next board event to redraw.
    wire.pushNow("captain");
    // Whether routines run follows Captain's switch and model (`routines.status`).
    wire.pushNow("routines");
    const ids =
      touched === "all"
        ? conversations.list().map((c) => c.id)
        : (touched ?? []);
    for (const id of ids) wire.pushNow(`conversations.${id}`);
  };

  // The routines: their rows, the runs that carry them out and the clock that starts the runs.
  const now = options.routines?.now ?? Date.now;
  const routines = new RoutineStore(db, now);
  // A run the last process left going is not going now; reclaim non-expired trigger events back to pending.
  routines.recover(INTERRUPTED, options.routines?.eventTtlMs);
  const routinesChanged = (routineId: string): void => {
    wire?.pushNow("routines");
    wire?.pushNow(`routines.${routineId}`);
  };
  // Routines are Captain's: a run is a new Captain session, and with Captain off nothing runs.
  // Captain and the engine are made further down; they are read from here when a run needs them.
  const made: {
    captain?: CaptainService;
    engine?: Engine;
    channels?: ChannelService;
  } = {};
  const routineStatus = (): RoutinesStatus => {
    const identity = captainOn ? made.captain?.identity() : undefined;
    if (identity === undefined)
      return { captainOn: false, reason: "no_captain" };
    if (made.captain?.settings().supervisorEnabled !== true)
      return { captainOn: false, reason: "supervisor_off" };
    if (identity.model === null)
      return { captainOn: false, reason: "no_model" };
    return { captainOn: true, reason: null };
  };
  const runner = new RoutineRunner({
    store: routines,
    dataDir,
    now,
    timeoutMs: options.routines?.timeoutMs,
    reviseTimeoutMs: options.routines?.reviseTimeoutMs,
    ...(options.routines?.eventTtlMs === undefined
      ? {}
      : { eventTtlMs: options.routines.eventTtlMs }),
    changed: routinesChanged,
    warn,
    captain: {
      status: routineStatus,
      model: () => made.captain?.identity()?.model ?? undefined,
      is: (agentId) =>
        agentId !== undefined && made.captain?.identity()?.agentId === agentId,
      open: async (input) => {
        const identity = made.captain?.identity();
        const agent =
          identity === undefined ? undefined : agents.get(identity.agentId);
        if (agent === undefined) throw new Error("Captain is not set up");
        return await made.engine!.openRunSession({
          key: input.key,
          existing: null,
          title: input.title,
          agent,
          machine: machines.primary()!,
          cwd: input.cwd,
          created: input.created,
        });
      },
      // The report is on the routines page; Captain's chat gets a line that says so and links to
      // it. Its title, never its body's neighbour the handoff.
      reported: async (routine, run) => {
        const { conversationId } = await made.captain!.conversation();
        timeline.system(
          conversationId,
          `Routine "${routine.name}" reported: ${run.title ?? "(untitled)"}`,
          {
            event: "routine_report",
            routineId: routine.id,
            routineName: routine.name,
            runId: run.id,
            title: run.title,
          },
        );
        changed([conversationId]);
      },
    },
  });
  // The task board's rows. What counts a session, asks about it or remembers it knows it by the
  // conversation it is held in, or the one its task came from (`session-owner.ts`).
  const taskRows = new TaskStore(db);
  const runRows = new TaskRunStore(db);
  const taskOfRun = (runId: string) => runRows.get(runId)?.taskId;
  // What each task's runs used, in tokens: counted from the model layer (eta's own loop) or from a
  // run's transcript (an external runtime), and filled in once for the runs from before.
  const taskUsage = new TaskUsageStore(db, {
    dataDir,
    executorOf: (taskId) => {
      const task = taskRows.get(taskId);
      return task === undefined ? null : executorOf(task);
    },
    warn,
  });
  // The plan each task's executor keeps in its session, read from the session's journal.
  const taskSteps = new TaskSteps({
    dataDir,
    taskOfSession: (sessionId) => runRows.bySession(sessionId)?.taskId,
  });
  const originOf = (meta: SessionMeta): SessionMeta => ({
    ...meta,
    conversationId: conversationOf(
      ownerOf(meta.conversationId, taskOfRun),
      (taskId) => taskRows.get(taskId)?.originConversationId,
    ),
  });
  // A model request ended, for a session of this host or of a daemon: count it.
  const generated = (meta: SessionMeta, message: AssistantMessage): void => {
    try {
      usage.record(
        entryOf(originOf(meta), message, runner.routineOf(meta) ?? null),
      );
      // Run traffic, not a click: the paced push, so a busy agent costs a bounded number of frames.
      wire?.push("usage");
    } catch (error) {
      warn(`[eta] could not record a generation: ${String(error)}`);
    }
    try {
      taskUsage.fromModel(runRows.bySession(meta.id), message);
    } catch (error) {
      warn(`[eta] could not count a generation for its task: ${String(error)}`);
    }
  };
  const scheduler: Scheduler = new Scheduler({
    store: routines,
    fire: (routineId) => runner.fire(routineId),
    now,
    timer: options.routines?.timer ?? true,
    warn,
  });
  const triggerHub = new TriggerHub({
    store: routines,
    runner,
    captainStatus: routineStatus,
    now,
    changed: routinesChanged,
    warn,
    ...(options.routines?.coalesceMs === undefined
      ? {}
      : { coalesceMs: options.routines.coalesceMs }),
    ...(options.routines?.eventTtlMs === undefined
      ? {}
      : { eventTtlMs: options.routines.eventTtlMs }),
    ...(options.routines?.maxPendingPerRoutine === undefined
      ? {}
      : { maxPendingPerRoutine: options.routines.maxPendingPerRoutine }),
    ...(options.routines?.maxBatch === undefined
      ? {}
      : { maxBatch: options.routines.maxBatch }),
  });
  const secretKey = loadSecretKey(dataDir);
  const exporter = new Exporter({
    store: diagnostics,
    settings: new SettingStore(db),
    credentials: new EncryptedCredentialTable(db, secretKey),
    resource: { version: VERSION, os: platform() },
    changed: () => wire?.pushNow("diagnostics"),
  });
  const rssTriggers = new RssTriggerProvider({
    settings: new SettingStore(db),
    now: options.rss?.now ?? now,
    timer: options.rss?.timer ?? options.routines?.timer ?? true,
    warn,
    ...(options.rss?.fetch === undefined ? {} : { fetch: options.rss.fetch }),
    ...(options.rss?.allowPrivateNetwork === undefined
      ? {}
      : { allowPrivateNetwork: options.rss.allowPrivateNetwork }),
    ...(options.rss?.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.rss.timeoutMs }),
    ...(options.rss?.maxBytes === undefined
      ? {}
      : { maxBytes: options.rss.maxBytes }),
    ...(options.rss?.backoffBaseMs === undefined
      ? {}
      : { backoffBaseMs: options.rss.backoffBaseMs }),
    ...(options.rss?.backoffMaxMs === undefined
      ? {}
      : { backoffMaxMs: options.rss.backoffMaxMs }),
  });
  const webhookTriggers = new WebhookTriggerProvider({
    settings: new SettingStore(db),
    secretKey,
    publicUrl: options.publicUrl,
    now: options.webhook?.now ?? now,
    warn,
    ...(options.webhook?.maxBodyBytes === undefined
      ? {}
      : { maxBodyBytes: options.webhook.maxBodyBytes }),
    ...(options.webhook?.rateLimitMax === undefined
      ? {}
      : { rateLimitMax: options.webhook.rateLimitMax }),
    ...(options.webhook?.rateLimitWindowMs === undefined
      ? {}
      : { rateLimitWindowMs: options.webhook.rateLimitWindowMs }),
  });
  const webMonitorTriggers = new WebMonitorTriggerProvider({
    settings: new SettingStore(db),
    now: options.webMonitor?.now ?? now,
    timer: options.webMonitor?.timer ?? options.routines?.timer ?? true,
    warn,
    ...(options.webMonitor?.fetch === undefined
      ? {}
      : { fetch: options.webMonitor.fetch }),
    ...(options.webMonitor?.allowPrivateNetwork === undefined
      ? {}
      : { allowPrivateNetwork: options.webMonitor.allowPrivateNetwork }),
    ...(options.webMonitor?.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.webMonitor.timeoutMs }),
    ...(options.webMonitor?.maxBytes === undefined
      ? {}
      : { maxBytes: options.webMonitor.maxBytes }),
    ...(options.webMonitor?.backoffBaseMs === undefined
      ? {}
      : { backoffBaseMs: options.webMonitor.backoffBaseMs }),
    ...(options.webMonitor?.backoffMaxMs === undefined
      ? {}
      : { backoffMaxMs: options.webMonitor.backoffMaxMs }),
  });
  const fileWatchTriggers = new FileWatchTriggerProvider({
    settings: new SettingStore(db),
    now: options.fileWatch?.now ?? now,
    timer: options.fileWatch?.timer ?? options.routines?.timer ?? true,
    home: options.fileWatch?.home ?? options.home,
    warn,
    ...(options.fileWatch?.platform === undefined
      ? {}
      : { platform: options.fileWatch.platform }),
    ...(options.fileWatch?.maxFiles === undefined
      ? {}
      : { maxFiles: options.fileWatch.maxFiles }),
    ...(options.fileWatch?.watch === undefined
      ? {}
      : { watch: options.fileWatch.watch }),
    ...(options.fileWatch?.fs === undefined
      ? {}
      : { fs: options.fileWatch.fs }),
    ...(options.fileWatch?.backoffBaseMs === undefined
      ? {}
      : { backoffBaseMs: options.fileWatch.backoffBaseMs }),
    ...(options.fileWatch?.backoffMaxMs === undefined
      ? {}
      : { backoffMaxMs: options.fileWatch.backoffMaxMs }),
  });
  const etaEventBus = new EtaEventBus({ warn });
  const etaEventsTriggers = new EtaEventsTriggerProvider({
    bus: etaEventBus,
    conversations,
    agents,
    now,
    warn,
  });
  triggerHub.register(rssTriggers);
  triggerHub.register(webhookTriggers);
  triggerHub.register(webMonitorTriggers);
  triggerHub.register(fileWatchTriggers);
  triggerHub.register(etaEventsTriggers);
  runner.setRunFinishedListener((routineId) =>
    triggerHub.onRunFinished(routineId),
  );
  const routineService = new RoutineService({
    store: routines,
    scheduler,
    triggers: triggerHub,
    now,
    changed: routinesChanged,
  });

  // Other machines. What the primary does for them needs the server (its models) and the
  // product's own hooks and tables, none of which exist yet, so it reads them when asked.
  let running: AssembledServer | undefined;
  const later: {
    taskRunner?: TaskRunner;
    captainSupervisor?: CaptainSupervisor;
    hooks?: Required<SessionHooks>;
    inbox?: Inbox;
    plugins?: Plugins;
    mcp?: McpService;
  } = {};
  const placeStore = new PlaceStore(db);
  // A released host sends machines to its release for the daemon: the one the settings name.
  const upgradeSettings = new SettingStore(db);
  options.daemonBuilds?.follow(() => upstreamOf(upgradeSettings));
  const hub = new MachineHub({
    machines,
    changed: () => {
      wire?.pushNow("machines");
      // A machine that came up may be the one a run was waiting for.
      later.taskRunner?.pump();
    },
    warn,
    linked: (event) =>
      diagnostics.log(
        linkEntry(event, machines.get(event.machineId)?.name ?? ""),
      ),
    builds: options.daemonBuilds,
    ...(options.tailscale === undefined
      ? {}
      : {
          identify: async (request: Request) => {
            const address = peerAddressOf(request);
            return address === undefined
              ? undefined
              : await options.tailscale!.ownNode(address);
          },
        }),
    serve: (link) =>
      serveLink(link, {
        taskRun: (session) => {
          const run = runRows.bySession(session);
          const task = run === undefined ? undefined : taskRows.get(run.taskId);
          // The agent the session is: a mentioned agent's own, else the task's executor.
          const agentId =
            run?.agentId ?? (task === undefined ? null : executorOf(task));
          if (
            run === undefined ||
            agentId == null ||
            run.machineId === null ||
            run.workspace === null
          )
            return undefined;
          return {
            // What the session is held in: the key it was made with, which is what the daemon
            // files its prompt and tools under, whatever run is working in it now.
            key: sessionKeyOf(run),
            agentId,
            machineId: run.machineId,
            cwd: run.workspace,
          };
        },
        conversations,
        projects,
        machines,
        models: () => running?.models,
        hooks: () => later.hooks,
        approvals: () => later.inbox?.approvals() ?? [],
        // MCP's credentials are made below, before any link is up.
        mcpCredential: async (raw) => {
          if (later.mcp === undefined) throw new Error("the host is starting");
          return await later.mcp.relay(raw);
        },
        generated,
        warn,
      }),
  });
  const onMachine = new MachinePlaces({
    hub,
    ...(options.places === undefined ? {} : { local: options.places }),
  });
  const mirrors = new SessionMirrors(hub, (id) => machines.get(id)?.name);
  const mcp = new McpService({
    db,
    key: secretKey,
    dataDir,
    home: options.home ?? homedir(),
    agents: () => agents.list().map(({ id, name }) => ({ id, name })),
    // Read when a session opens or the settings page asks; the plugins are made just below.
    pluginSources: ({ agentId }) => later.plugins?.mcpSourcesFor(agentId) ?? [],
    publicUrl: options.publicUrl,
    changed: () => {
      wire?.pushNow("mcp");
      // A plugin's server shows its sign-in; one that just signed in or out moved it.
      wire?.pushNow("plugins");
    },
    warn,
    ...options.mcp,
  });
  later.mcp = mcp;
  // The plugins agents use: what is on disk, what the user configured and what each may read.
  const plugins = new Plugins({
    db,
    dataDir,
    key: secretKey,
    agents,
    machines,
    hub,
    changed: () => {
      wire?.pushNow("plugins");
      wire?.pushNow("agents");
      wire?.pushNow("mcp");
    },
    warn,
    fetchFn: mcp.refreshFetch,
  });
  later.plugins = plugins;
  const storedSecrets = hostSecrets(
    new EncryptedCredentialTable(db, secretKey),
    join(dataDir, "config.json"),
  );
  diagnostics.setSecrets(() => [
    ...(options.accessToken === undefined ? [] : [options.accessToken]),
    ...exporter.secrets(),
    ...plugins.redactionsFor(undefined).map(({ value }) => value),
    ...storedSecrets(),
  ]);
  const router = new RemoteSessionsRouter({
    conversations,
    runs: runRows,
    machines,
    hub,
    models: () => running?.models,
    rows: () => mirrors.rows(),
  });
  const remotePlace = new RemotePlace({
    hub,
    mirrors,
    models: () => running?.models,
    defaults: async () => (await running?.defaults()) ?? {},
    hooks: () => later.hooks,
    plugins,
    home: options.home ?? homedir(),
    forward: (action, args) => router.forward(action, args),
    warn,
  });

  const targets = new ConversationTargets({ conversations, timeline });
  const created = (id: string): void => targets.add(id);

  // The task board, and the artifacts its cards list.
  const artifactRows = new ArtifactStore(db);
  const artifactsOf = (taskId: string) => artifactRows.latestOfTask(taskId);
  // Files attached to messages and to tasks' comments.
  const attachments = new AttachmentStore(db, dataDir);
  const board = new TaskBoard({
    attachments,
    db,
    tasks: taskRows,
    runs: runRows,
    cards: new TaskCards({
      db,
      tasks: taskRows,
      timeline,
      conversations,
      projects,
      machines,
      agents,
      artifactsOf,
    }),
    conversations,
    projects,
    machines,
    agents,
    artifactsOf,
    changed,
    warn,
  });
  const inbox = new Inbox({
    interactions,
    settings: new SettingStore(db),
    timeline,
    changed: () => {
      wire?.pushNow("inbox");
      captainChangeObserver?.();
    },
    warn,
  });
  const captainStore = new CaptainStore(db);
  const captainAudit = new CaptainAudit(dataDir);
  const captainMemory = new CaptainMemory({
    db,
    dataDir,
    agents,
    projects,
    conversations,
  });
  // Reading the web: pages and searches, for every session that has the tools.
  const web =
    options.web === undefined ? undefined : new Web({ ...options.web, warn });
  // Where a channel that writes into this conversation is bound: Captain's own, or the group.
  const channelTargetOf = (
    conversationId: string | null,
  ): StoredTarget | undefined => {
    const conversation =
      conversationId === null ? undefined : conversations.get(conversationId);
    if (conversation === undefined) return undefined;
    return conversation.kind === "captain"
      ? { kind: "captain" }
      : { kind: "group", id: conversation.id };
  };
  // The name of the agent that wrote a reply, as it is now when the words go out; with none, they go unnamed.
  const speakerOf = (replyId: string): string | undefined => {
    const agentId = timeline.get(replyId)?.agentId;
    return (
      (agentId == null ? undefined : agents.get(agentId)?.name.trim()) ||
      undefined
    );
  };
  // A reply that answers a message a channel wrote (its thread's root carries `data.channel`, which
  // only the host writes) goes back to that message's sender. Anything else goes nowhere.
  const channelOf = (run: {
    replyId: string;
    conversationId: string;
  }):
    | {
        target: StoredTarget;
        to: { channelId: string; senderId: string };
        speaker: string | undefined;
      }
    | undefined => {
    const reply = timeline.get(run.replyId);
    const root =
      reply?.rootMessageId == null
        ? undefined
        : timeline.get(reply.rootMessageId);
    const mark = root?.author === "system" ? root.data.channel : undefined;
    const target = channelTargetOf(run.conversationId);
    if (typeof mark !== "object" || mark === null || target === undefined)
      return undefined;
    const { channelId, senderId } = mark as {
      channelId?: unknown;
      senderId?: unknown;
    };
    if (typeof channelId !== "string" || typeof senderId !== "string")
      return undefined;
    return {
      target,
      to: { channelId, senderId },
      speaker: speakerOf(run.replyId),
    };
  };
  // An agent's words go back to the sender they answer, and to every sender of the channels that
  // mirror this conversation (the sender they answer has them already, and is skipped there).
  const sayToChannels = async (run: {
    replyId: string;
    conversationId: string;
    said: string;
  }): Promise<void> => {
    const channels = made.channels;
    if (channels === undefined) return;
    const block = `${run.replyId}:text`;
    const via = channelOf(run);
    if (via !== undefined)
      await channels.reply(via.target, via.to, run.said, via.speaker, block);
    const target = channelTargetOf(run.conversationId);
    if (target !== undefined)
      await channels.mirrorText(
        target,
        block,
        run.said,
        speakerOf(run.replyId),
      );
  };
  // A file an agent sent: to the sender its words would go to; and to every sender of the channels
  // that mirror this conversation, which also makes up for a send to that sender that did not work.
  const channelFile = async (run: {
    replyId: string;
    conversationId: string;
    messageId: string;
    file: ChannelFile;
    caption: string;
  }): Promise<string> => {
    const channels = made.channels;
    const block = `${run.messageId}:file`;
    const via = channelOf(run);
    let said =
      "Not sent to a chat app: this turn was not started by a message from one.";
    if (via !== undefined && channels !== undefined) {
      const outcome = await channels.sendFile(
        via.target,
        via.to,
        run.file,
        run.caption,
        via.speaker,
        block,
      );
      said = outcome.sent
        ? `Also sent to the sender's direct chat on ${outcome.via}.`
        : `Not sent to the chat app: ${outcome.reason}.`;
    }
    const target = channelTargetOf(run.conversationId);
    const mirrored =
      channels === undefined || target === undefined
        ? 0
        : await channels.mirrorFile(
            target,
            block,
            run.file,
            run.caption,
            speakerOf(run.replyId),
          );
    return mirrored === 0
      ? said
      : `${said} Mirrored to ${mirrored} chat account${mirrored === 1 ? "" : "s"}.`;
  };
  // What a person wrote goes to every sender of the channels that mirror this conversation: the
  // words, then each file. A person is the user in eta (author "user") or a sender of a channel (a
  // "system" row with `data.channel`, which only the host writes); a channel's own sender is not
  // sent it back. Other rows (cards, Captain's, reviews) are not. A held message gets here when a
  // lane takes it, not when it is written.
  const userSaid = async (message: MessageView): Promise<void> => {
    const channels = made.channels;
    const target = channelTargetOf(message.conversationId);
    if (channels === undefined || target === undefined) return;
    const mark = message.author === "system" ? message.data.channel : undefined;
    const via =
      typeof mark === "object" && mark !== null
        ? (mark as {
            channelId?: unknown;
            platform?: unknown;
            senderName?: unknown;
          })
        : undefined;
    const from =
      message.author === "user"
        ? ({ eta: true } as const)
        : typeof via?.channelId === "string" &&
            typeof via.platform === "string" &&
            typeof via.senderName === "string"
          ? {
              channelId: via.channelId,
              platform: via.platform,
              name: via.senderName,
            }
          : undefined;
    if (from === undefined) return;
    // A channel's text starts with the host's header line and an empty line; the words follow.
    const body =
      "eta" in from
        ? message.text
        : message.text.slice(
            message.text.includes("\n\n")
              ? message.text.indexOf("\n\n") + 2
              : 0,
          );
    const files = attachments.carried(message.data).map((record) => {
      // Read once, however many senders it goes to; a file that is gone fails each of them alike.
      let bytes: Promise<ChannelFile> | undefined;
      return {
        name: record.name,
        load: () =>
          (bytes ??= readFile(attachments.pathOf(record)).then((data) => ({
            name: record.name,
            contentType: record.contentType,
            bytes: new Uint8Array(data),
          }))),
      };
    });
    await channels.mirrorUser(target, message.id, from, body, files);
  };
  // The sender of a channel message sees "typing" from when its reply starts until it ends, whatever way.
  const typing = new Map<string, () => void>();
  const runHooks = combineRunHooks([
    {
      started: (run) => {
        const via = channelOf(run);
        if (via === undefined || made.channels === undefined) return;
        typing.set(run.replyId, made.channels.typing(via.target, via.to));
      },
      afterRun: (run) => {
        typing.get(run.replyId)?.();
        typing.delete(run.replyId);
        if (run.status !== "done") return;
        made.captain?.replyEnded(run.replyId);
        return sayToChannels(run);
      },
    },
  ]);
  const engine = new Engine({
    db,
    attachments,
    shell: (machine) => transportOn(machine, hub),
    models: () => running?.models,
    agents,
    machines,
    projects,
    conversations,
    policies,
    timeline,
    changed,
    warn,
    remote: remotePlace,
    stopGraceMs: options.replies?.stopGraceMs,
    pluginStamp: (agent) => plugins.stampOf(agent.id),
    pluginsRead: () => plugins.registry.refresh(),
    sessionStamp: (conversationId) =>
      `${made.captain?.memoryEnabled({ conversationId }) === false ? ":memory-paused" : ""}:base:${
        captainStore.latestPrompt("global", "base")?.version ?? 0
      }`,
    runHooks,
    channelFile,
    messaged: userSaid,
  });
  // The executors of tasks: a fresh session of the agent that made a task for each run, on the
  // machine of the task's project.
  const transport = (machine: MachineRecord) => transportOn(machine, hub);
  const taskWorkspaceFor = workspaceChooser({
    conversations,
    projects,
    machines,
    transport,
  });
  const taskSettings = new SettingStore(db);
  const taskRunner = new TaskRunner({
    board,
    tasks: taskRows,
    runs: runRows,
    agents,
    machines,
    projects,
    conversations,
    timeline,
    engine,
    attachments,
    transport,
    dataDir,
    hooks: runHooks,
    changed: (touched) => changed(touched),
    usage: taskUsage,
    warn,
    reactToResults: () => boardSettings(taskSettings).reactToResults,
    isCaptain: (agentId) => made.captain?.identity()?.agentId === agentId,
  });
  later.taskRunner = taskRunner;
  void taskUsage
    .backfill()
    .catch((error: unknown) =>
      warn(
        `[eta] could not fill in the usage of earlier task runs: ${String(error)}`,
      ),
    );
  const captain = new CaptainService({
    dataDir,
    db,
    home: options.home ?? homedir(),
    store: captainStore,
    audit: captainAudit,
    agents,
    machines,
    plugins,
    projects,
    conversations,
    policies,
    timeline,
    attachments,
    inbox,
    memory: captainMemory,
    engine,
    created,
    board,
    tasks: taskRows,
    runs: runRows,
    runner: taskRunner,
    changed,
    warn,
    workspaceFor: taskWorkspaceFor,
    resolvePath: async (machine, raw) => {
      try {
        return await onMachine.ask(machine, { op: "resolve", path: raw });
      } catch (error) {
        throw wireFailure(error, raw);
      }
    },
    routines: routineService,
    channels: () => made.channels,
  });
  made.captain = captain;
  made.engine = engine;
  inbox.onOpened((interaction) => captain.inboxOpened(interaction));
  inbox.onSettled((interaction, sourceInteractionId) =>
    captain.inboxSettled(interaction, sourceInteractionId),
  );
  const captainSupervisor = new CaptainSupervisor({
    store: captainStore,
    audit: captainAudit,
    captain,
    board,
    runs: runRows,
    machines,
    runner: taskRunner,
    inbox,
    timer: options.routines?.timer ?? true,
    warn,
    changed: () => wire?.pushNow("captain"),
  });
  later.captainSupervisor = captainSupervisor;
  // Chat channels: direct messages from people on a channel's list, written into a conversation
  // as rows of the system (never of the user) that say where they came from.
  const answerCaptainInbox: Parameters<
    typeof captainSessionTools
  >[0]["answerInbox"] = async (interactionId, response) =>
    await inbox.answerWith(
      interactionId,
      response,
      async (sessionId, questionId, value) => {
        const machine = router.machineOf(sessionId);
        if (machine !== undefined) {
          const result = (await router.forward("answer", {
            session: sessionId,
            questionId,
            response: value,
          })) as { answered?: unknown } | undefined;
          return result?.answered === true;
        }
        const managed = await running?.sessions.session(sessionId);
        return managed?.session.ask?.answer(questionId, value) === true;
      },
    );

  const channelDecisions = createDecisions({
    board,
    timeline,
    inbox,
    proposals: {
      pending: (conversationId) => captain.pendingProposals(conversationId),
      decide: async (operationId, decision) =>
        await captain.decideOperation(operationId, decision),
    },
    agentName: (agentId) => agents.get(agentId)?.name,
    answer: async (interactionId, response) =>
      await answerCaptainInbox(interactionId, response),
  });
  const channels = new ChannelService({
    store: new ChannelStore(db, secretKey, options.channels?.now ?? now),
    adapters: [
      createTelegramAdapter({
        longPollSeconds: options.channels?.longPollSeconds,
        apiBase: options.channels?.apiBase,
      }),
      createWeixinAdapter(options.channels?.weixin),
    ],
    group: (id) => {
      const conversation = conversations.get(id);
      return conversation === undefined || conversation.kind !== "group"
        ? undefined
        : { name: conversation.name, usable: !conversation.archived };
    },
    captain: async () =>
      captainOn ? (await captain.conversation()).conversationId : undefined,
    // The group of a channel nobody gave a target: Captain alone, in Captain's own project, which
    // always exists. With Captain the only member it is the steward, so what is written there wakes it.
    makeGroup: async ({ name, goal }) => {
      if (!captainOn)
        throw new Error(
          "Captain is off, so a group for the channel cannot be made; choose a group",
        );
      const { agent } = await captain.conversation();
      const project = ensureHome({ dataDir, machines, projects }, agent);
      if (groupNamed(conversations, project.id, name) !== undefined)
        throw new Error(
          `a group named "${name}" already exists; choose it as the target, or give the channel another name`,
        );
      const group = createGroup(
        { agents, machines, projects, conversations },
        { projectId: project.id, agentIds: [agent.id], name, goal },
      );
      created(group.id);
      changed([group.id]);
      return group.id;
    },
    members: (groupId) =>
      conversations.participants(groupId).flatMap((participant) => {
        const agent = agents.get(participant.agentId);
        return agent === undefined ? [] : [{ id: agent.id, name: agent.name }];
      }),
    deliver: async (input) => {
      const files: string[] = [];
      for (const image of input.images)
        files.push(
          (
            await attachments.save(
              { conversationId: input.conversationId },
              image,
            )
          ).id,
        );
      await engine.send({
        conversationId: input.conversationId,
        text: input.text,
        author: "system",
        data: input.data,
        mentions: input.mentions,
        mode: "queue",
        clientId: input.clientId,
        attachments: files,
      });
    },
    decisions: channelDecisions,
    changed: () => wire?.pushNow("channels"),
    warn,
    now: options.channels?.now ?? now,
    timer: options.channels?.timer ?? options.routines?.timer ?? true,
    fetch: options.channels?.fetch,
    allowPrivateNetwork: options.channels?.allowPrivateNetwork,
    timeoutMs: options.channels?.timeoutMs,
    backoffBaseMs: options.channels?.backoffBaseMs,
    backoffMaxMs: options.channels?.backoffMaxMs,
    weixinLoginPollMs: options.channels?.weixinLoginPollMs,
  });
  made.channels = channels;
  captainChangeObserver = () => {
    captainSupervisor.requestTick();
    triggerHub.captainChanged();
  };
  board.onChange(() => {
    captain.refreshAssignments();
    captainSupervisor.requestTick();
    wire?.pushNow("captain");
  });
  // Where a task was proposed and who made it, for the events the routines filter on.
  const taskOriginOf = (task: TaskRecord | undefined) => {
    const originId = task?.originConversationId ?? null;
    const group = originId === null ? undefined : conversations.get(originId);
    const creator = task?.createdBy.agentId ?? null;
    return {
      groupId: group?.id ?? null,
      groupName: group?.name ?? null,
      groupKind:
        group === undefined
          ? null
          : group.kind === CAPTAIN_KIND
            ? ("captain" as const)
            : ("group" as const),
      creator,
      creatorName:
        creator === null ? null : (agents.get(creator)?.name ?? null),
    };
  };
  board.onStatusChange((change) => {
    const assigneeId = executorOf(change.task);
    const assigneeName =
      assigneeId === null ? null : (agents.get(assigneeId)?.name ?? null);
    const occurredAt = now();
    etaEventBus.emit({
      type: TASK_STATUS_CHANGED_TRIGGER,
      eventId: `task-status:${change.task.id}:${crypto.randomUUID()}`,
      occurredAt,
      payload: {
        taskId: change.task.id,
        number: change.task.number,
        title: change.task.title,
        from: change.from,
        to: change.to,
        assignee: assigneeId,
        assigneeName,
        ...taskOriginOf(change.task),
        actor: change.actor,
        reason: change.reason,
        occurredAt,
      },
    });
  });
  taskRunner.onRunFinished(({ run, task }) => {
    if (
      run.status !== "completed" &&
      run.status !== "failed" &&
      run.status !== "interrupted"
    ) {
      return;
    }
    const assigneeId =
      run.agentId ?? (task === undefined ? null : executorOf(task));
    const assigneeName =
      assigneeId === null ? null : (agents.get(assigneeId)?.name ?? null);
    const occurredAt = run.finishedAt ?? now();
    etaEventBus.emit({
      type: TASK_RUN_FINISHED_TRIGGER,
      eventId: `task-run:${run.id}:finished`,
      occurredAt,
      payload: {
        taskId: run.taskId,
        number: task?.number ?? 0,
        title: task?.title ?? "",
        runId: run.id,
        status: run.status,
        reason: run.error,
        errorCode: run.errorCode,
        agentId: run.agentId,
        assignee: assigneeId,
        assigneeName,
        ...taskOriginOf(task),
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        occurredAt,
      },
    });
  });
  // Nothing is running yet, so the runs the last process left going cannot be.
  taskRunner.recover();
  // A parent's status is a copy of what its subtasks make: one the last process left stale is
  // made again now, before the queue is looked at, so what waits for it reads the right one.
  const corrected = board.reconcile();
  if (corrected.length > 0)
    warn(
      `[eta] corrected the status of ${corrected.length} parent task(s) from their subtasks`,
    );
  // Done and cancelled tasks left quiet are put away, now and every hour.
  const archiver = new TaskArchiver({
    board,
    settings: taskSettings,
    timer: options.routines?.timer ?? true,
    warn,
  });
  archiver.start();
  // Drafts nobody answered are settled as the user's setting says, looked at every half minute.
  const draftExpirer = new TaskDraftExpirer({
    board,
    settings: taskSettings,
    timer: options.routines?.timer ?? true,
    warn,
  });
  draftExpirer.start();

  const limits = { ...DEFAULT_LIMITS, ...options.artifactLimits };
  const artifactsRoot = join(dataDir, "artifacts");
  const artifacts = new ArtifactService({
    store: artifactRows,
    root: artifactsRoot,
    limits,
    kinds: KINDS,
    key: loadKey(join(artifactsRoot, ".preview-key")),
    changed: () => wire?.pushNow("artifacts"),
  });
  const artifactRoutes = createArtifactRoutes(artifacts);
  const attachmentRoutes = createAttachmentRoutes(attachments);

  const taskAsks = new TaskAsks({
    tasks: taskRows,
    runs: runRows,
    agents,
    board,
    runner: taskRunner,
    inbox,
    answer: async (interactionId, response) =>
      await answerCaptainInbox(interactionId, response),
    captainOwns: (interaction, makerId) =>
      captain.identity()?.agentId === makerId ||
      captain.assignmentForInbox(interaction) !== undefined,
    enabled: () => boardSettings(taskSettings).autoAnswerAsks,
    changed: () => wire?.pushNow("inbox"),
    warn,
    timeoutMs: options.tasks?.askTimeoutMs,
  });
  inbox.onOpened((interaction) => taskAsks.opened(interaction));
  // What waits on a person is offered, with buttons, to the channels that write into its conversation.
  const announceToChannels = (
    conversationId: string | null,
    prompt: PromptIn,
  ) => {
    const target = channelTargetOf(conversationId);
    if (target !== undefined) void channels.announce(target, prompt);
  };
  board.onDrafted((draft) =>
    announceToChannels(
      draft.conversationId,
      channelDecisions.draftPrompt(draft),
    ),
  );
  inbox.onOpened((interaction) =>
    announceToChannels(
      interaction.conversationId,
      channelDecisions.questionPrompt(interaction),
    ),
  );
  // What Captain proposes waits on the person too: it goes where the conversation it came from is bound.
  captain.proposals.onProposed((proposed) =>
    announceToChannels(
      proposed.originConversationId,
      channelDecisions.proposalPrompt(proposed.operation),
    ),
  );

  // Each feature that adds tools, tool middleware or a question observer to sessions is one entry
  // here; the order is the order its tools and middleware are installed in.
  const productHooks: SessionHooks[] = [
    { toolMiddleware: approvalMiddleware(inbox) },
    {
      toolMiddleware: ({ meta }) =>
        captain.identity()?.agentId === meta.agentId
          ? [
              {
                name: "captain-redaction",
                after(_name, _args, result) {
                  return redactToolResult(result);
                },
              },
            ]
          : [],
    },
    {
      sessionTools: captainSessionTools({
        service: captain,
        agents,
        projects,
        conversations,
        timeline,
        board,
        tasks: taskRows,
        inbox,
        attachments,
        memory: captainMemory,
        server: () => running,
        router,
        answerInbox: answerCaptainInbox,
        dataDir,
      }),
      /**
       * Captain may not have the task tools (see `captain/pin.ts`), and a session's pin
       * outlives the build that wrote it: another build on this data directory installs them and
       * widens the pin, and the next Captain-aware open would then fail every run with
       * `configured_tools_unavailable`. Narrowing the pin here is what keeps Captain runnable.
       */
      sessionAttach: async ({ meta, session }) => {
        if (captain.identity()?.agentId !== meta.agentId) return;
        const dropped = repairCaptainToolPin(session);
        if (dropped.length > 0)
          warn(
            `[eta] session ${meta.id}: took tools Captain may not have off its pin: ${dropped.join(", ")}`,
          );
      },
    },
    {
      sessionTools: engine.sessionTools,
      askObserve: engine.askObserve,
      sessionAttach: engine.sessionAttach,
    },
    { sessionTools: runner.sessionTools },
    {
      // A step moved in a task's session: its page is told. The journal takes the ledger a moment
      // after the event, so the page reads it a moment later.
      sessionAttach: ({ meta, session }) => {
        const on = kernelOn(session.kernel.ctx);
        const moved = () => taskSteps.changedSoon(meta.id, 100);
        on("task:created", moved);
        on("task:updated", moved);
        on("task:removed", moved);
        return Promise.resolve();
      },
    },
    {
      sessionTools: taskSessionTools({
        board,
        agents,
        runner: taskRunner,
        asks: taskAsks,
        workspaceFor: taskWorkspaceFor,
        captain: {
          isCaptain: (agentId) => captain.identity()?.agentId === agentId,
        },
      }),
    },
    {
      sessionTools: artifactSessionTools({
        artifacts,
        board,
        limits,
        taskOfRun,
        isCaptain: (agentId) => captain.identity()?.agentId === agentId,
        agentName: (agentId) => agents.get(agentId)?.name,
      }),
    },
    {
      sessionTools: pluginSessionTools({
        plugins,
        transportOf: (meta) => {
          // Where the session runs: its row knows, and a session with no row is this process's.
          const machineId =
            conversations.ofSession(meta.id)?.machineId ??
            runRows.bySession(meta.id)?.machineId;
          const machine =
            machineId === undefined || machineId === null
              ? machines.primary()
              : machines.get(machineId);
          if (machine === undefined) throw new Error("no such machine");
          return transport(machine);
        },
      }),
      toolMiddleware: ({ meta }) => [
        redactionMiddleware(() => plugins.redactionsFor(meta.agentId)),
      ],
    },
    {
      askObserve: (meta: SessionMeta) => inbox.askObserve(originOf(meta)),
    },
    ...(web === undefined ? [] : [{ sessionTools: webSessionTools(web) }]),
    { sessionTools: widgetSessionTools() },
    runTracer(diagnostics),
  ];
  // What the product's tools are, as a daemon's sessions get them (specs the daemon calls back).
  later.hooks = combineSessionHooks(productHooks);
  const sessionHooks = later.hooks;
  later.inbox = inbox;

  return {
    engine,
    board,
    archiver,
    draftExpirer,
    exporter,
    hub,
    captain,
    captainSupervisor,
    channels,
    scheduler,
    routines: {
      store: routines,
      runner,
      service: routineService,
      triggers: triggerHub,
    },
    sessionHooks,
    memoryEnabledFor: (meta) => captain.memoryEnabled(meta),
    baseSystemPromptFor: () => captain.basePrompt(),
    generated,
    skillDirsFor: (meta) => plugins.skillDirsFor(meta),
    runtimeExtrasFor: (meta) => plugins.runtimeExtrasFor(meta),
    mcp,
    fetch: async (request) =>
      (await hub.route(request)) ??
      (await mcp.route(request)) ??
      (await artifactRoutes(request)) ??
      (await attachmentRoutes(request)) ??
      (await webhookTriggers.route(request)) ??
      upgradeRoutes(request, dataDir),
    remote: router,
    endpoints: [hub.endpoint],
    setPrivateNetwork: (privateNetwork) => {
      web?.setPrivateNetwork(privateNetwork);
      rssTriggers.setPrivateNetwork(privateNetwork);
      webMonitorTriggers.setPrivateNetwork(privateNetwork);
      channels.setPrivateNetwork(privateNetwork);
    },
    close: async () => {
      await exporter.close();
      // The runs stop first: they work through the links and the session host.
      archiver.stop();
      draftExpirer.stop();
      captainSupervisor.stop();
      await channels.stop();
      await triggerHub.stop();
      taskSteps.stop();
      await taskRunner.detach();
      hub.close();
      mirrors.detach();
      plugins.close();
      await mcp.close();
      await captainAudit.close();
      await web?.close();
    },
    async mount(server) {
      running = server;
      wire = server.wire;
      if (captainOn) await captain.ensure();
      // Sessions on other machines show on this wire like any other; the ones that already
      // exist are known from the participants that hold them.
      mirrors.attach(server.wire, () =>
        machines
          .list()
          .filter((machine) => machine.kind === "daemon")
          .flatMap((machine) =>
            [
              ...conversations.sessionsOn(machine.id),
              ...runRows.sessionsOn(machine.id),
            ].map((session) => ({ session, machineId: machine.id })),
          ),
      );
      const pending = new Set([
        "agents",
        "machines",
        "projects",
        "places",
        "conversations",
        ...(captainOn ? ["captain"] : []),
        "routines",
        "channels",
        "tasks",
        "artifacts",
        "inbox",
        "usage",
        "diagnostics",
        "plugins",
        "mcp",
        "skills",
        ...(options.acp === undefined ? [] : ["acp"]),
      ]);
      let ready!: () => void;
      const everyone = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const applied = (name: string) => () => {
        pending.delete(name);
        if (pending.size === 0) ready();
      };
      const shared = { agents, machines, projects, conversations, timeline };
      const savedProxy = new SettingStore(db).get(PROXY_KEY);
      githubProxy.prefix = typeof savedProxy === "string" ? savedProxy : "";
      await plugins.start();
      const catalogCache = new CatalogCache(db, {
        maxRowBytes: 8 * 1024 * 1024,
        maxTotalBytes: 16 * 1024 * 1024,
      });
      const composio = new Composio({
        db,
        key: secretKey,
        settings: new SettingStore(db),
        cache: catalogCache,
        ...(options.composio?.baseUrl === undefined
          ? {}
          : { baseUrl: options.composio.baseUrl }),
        ...(options.composio?.timeoutMs === undefined
          ? {}
          : { timeoutMs: options.composio.timeoutMs }),
        ...(options.composio?.maxBytes === undefined
          ? {}
          : { maxBytes: options.composio.maxBytes }),
        ...(options.composio?.now === undefined
          ? {}
          : { now: options.composio.now }),
      });
      // A connected toolkit is a plugin of the agents; the sessions behind them are made from what
      // Composio says is connected, without holding up the start.
      plugins.setVirtual(composio);
      triggerHub.register(
        new ComposioTriggerProvider({
          composio,
          ...(options.composio?.pusherUrl === undefined
            ? {}
            : { pusherUrl: options.composio.pusherUrl }),
          ...(options.composio?.webSocket === undefined
            ? {}
            : { webSocket: options.composio.webSocket }),
          ...(options.composio?.now === undefined
            ? {}
            : { now: options.composio.now }),
          ...(options.composio?.catalogTtlMs === undefined
            ? {}
            : { catalogTtlMs: options.composio.catalogTtlMs }),
          ...(options.composio?.activityTimeoutMs === undefined
            ? {}
            : { activityTimeoutMs: options.composio.activityTimeoutMs }),
          ...(options.composio?.pongTimeoutMs === undefined
            ? {}
            : { pongTimeoutMs: options.composio.pongTimeoutMs }),
          ...(options.composio?.chunkTimeoutMs === undefined
            ? {}
            : { chunkTimeoutMs: options.composio.chunkTimeoutMs }),
          ...(options.composio?.reconnectBaseMs === undefined
            ? {}
            : { reconnectBaseMs: options.composio.reconnectBaseMs }),
          ...(options.composio?.reconnectMaxMs === undefined
            ? {}
            : { reconnectMaxMs: options.composio.reconnectMaxMs }),
          warn,
        }),
      );
      void composio.follow().catch(() => undefined);
      server.mount(
        "plugins",
        pluginsPlugin(
          {
            plugins,
            agents,
            market: new Market({
              settings: new SettingStore(db),
              plugins,
              dataDir,
              cache: catalogCache,
              composio,
            }),
            composio,
            mcp,
            icons: new IconCache(db),
            settings: new SettingStore(db),
          },
          applied("plugins"),
        ),
      );
      server.mount(
        "agents",
        agentsPlugin(
          {
            ...shared,
            policies,
            dataDir,
            db,
            engine,
            runner: taskRunner,
            plugins,
            changed,
            runtimes: options.runtimes,
            modelLevels: (model) => {
              const { provider, modelId } = parseModelId(model);
              const found = server.models.getModel(provider, modelId);
              return found === undefined ? undefined : thinkingLevelsFor(found);
            },
            machineRuntimes: async (machineId, fresh) => {
              const link = hub.link(machineId);
              if (link === undefined)
                throw new Error(
                  `${machines.get(machineId)?.name ?? machineId} is not online`,
                );
              const { runtimes } = await link.daemon(
                "runtimes",
                { fresh },
                { timeoutMs: 60_000 },
              );
              return runtimes;
            },
            runtimeAccount: options.runtimeAccount,
            machineRuntimeAccount: async (machineId, runtime) => {
              const link = hub.link(machineId);
              if (link === undefined)
                throw new Error(
                  `${machines.get(machineId)?.name ?? machineId} is not online`,
                );
              return await link.daemon(
                "runtimeAccount",
                { runtime },
                { timeoutMs: 70_000 },
              );
            },
            capturePrompt: (input) => {
              captainStore.appendPromptVersion({
                subjectId: input.agentId,
                kind: input.kind,
                content: input.content,
                actorAgentId: input.actorAgentId,
              });
            },
          },
          applied("agents"),
        ),
      );
      const acpService =
        options.acp === undefined
          ? undefined
          : new AcpService({
              local: options.acp,
              machines,
              link: (machineId) => hub.link(machineId),
              agents: () => agents.list(),
              groupCountOf: (agentId) =>
                conversations
                  .list()
                  .filter(
                    (conversation) =>
                      conversation.kind === "group" &&
                      conversations.participant(conversation.id, agentId) !==
                        undefined,
                  ).length,
              isAgentBusy: (agentId) =>
                timeline.agentStatuses().has(agentId) ||
                runRows.openOfAgent(agentId).length > 0,
              deleteAgent: (agentId, reason) =>
                deleteAgent(
                  {
                    dataDir,
                    db,
                    agents,
                    machines,
                    projects,
                    policies,
                    engine,
                    runner: taskRunner,
                  },
                  agentId,
                  { reason },
                ),
              afterAgentsDeleted: () => {
                changed("all");
                wire?.pushNow("tasks");
                wire?.pushNow("acp");
              },
              changed: () => wire?.pushNow("acp"),
            });
      server.mount(
        "machines",
        machinesPlugin(
          {
            machines,
            hub,
            removePreview: (machineId) =>
              previewRemoveMachine(
                {
                  machines,
                  agents,
                  projects,
                  conversations,
                  runs: runRows,
                  timeline,
                },
                machineId,
              ),
            remove: async (machineId) =>
              await removeMachine(
                {
                  dataDir,
                  db,
                  machines,
                  agents,
                  projects,
                  conversations,
                  policies,
                  timeline,
                  engine,
                  runs: runRows,
                  runner: taskRunner,
                  hub,
                  targets,
                  attachments,
                  mirrors,
                  plugins,
                  acp: acpService,
                  changed,
                  pushAfterRemove: () => {
                    wire?.pushNow("tasks");
                    wire?.pushNow("acp");
                    wire?.pushNow("artifacts");
                  },
                },
                machineId,
              ),
            changed: () => {
              changed();
              // The limit may have moved: runs that were waiting for a slot can start.
              taskRunner.pump();
            },
            defaultUrl: async () =>
              await defaultDaemonUrl(
                options.hostname ?? "127.0.0.1",
                server.server.port,
                options.tailscale,
              ),
            tailnetUrl: async () =>
              await tailnetDaemonUrl(
                options.hostname ?? "127.0.0.1",
                server.server.port,
                options.tailscale,
              ),
            tailscale: options.tailscale,
            builds: options.daemonBuilds,
            ssh: options.ssh ?? sshRunner(join(dataDir, "run")),
            accessToken: options.accessToken,
          },
          applied("machines"),
        ),
      );
      server.mount(
        "projects",
        projectsPlugin(
          { ...shared, hub, places: placeStore, onMachine, changed },
          applied("projects"),
        ),
      );
      server.mount(
        "places",
        placesPlugin(
          {
            machines,
            projects,
            places: placeStore,
            onMachine,
            changed: () => wire?.pushNow("places"),
          },
          applied("places"),
        ),
      );
      server.mount(
        "conversations",
        conversationsPlugin(
          {
            ...shared,
            policies,
            engine,
            attachments,
            targets,
            changed,
            created,
          },
          applied("conversations"),
        ),
      );
      if (captainOn)
        server.mount(
          "captain",
          captainPlugin(
            { service: captain, policies, conversations, changed },
            applied("captain"),
          ),
        );
      server.mount(
        "routines",
        routinesPlugin(
          {
            store: routines,
            service: routineService,
            runner,
            scheduler,
            triggers: triggerHub,
            webhook: webhookTriggers,
            now,
            changed: routinesChanged,
          },
          applied("routines"),
        ),
      );
      server.mount(
        "channels",
        channelsPlugin({ service: channels }, applied("channels")),
      );
      server.mount(
        "tasks",
        tasksPlugin(
          {
            board,
            runner: taskRunner,
            usage: taskUsage,
            steps: taskSteps,
            workspaceFor: taskWorkspaceFor,
            settings: taskSettings,
            attachments,
            settingsChanged: () => {
              archiver.sweep();
              draftExpirer.sweep();
            },
          },
          applied("tasks"),
        ),
      );
      server.mount(
        "artifacts",
        artifactsPlugin({ artifacts, board }, applied("artifacts")),
      );
      server.mount(
        "inbox",
        inboxPlugin(
          {
            inbox,
            visible: (interaction) =>
              interaction.status !== "pending" ||
              (captain.assignmentForInbox(interaction) === undefined &&
                !taskAsks.holds(interaction)),
          },
          applied("inbox"),
        ),
      );
      server.mount("usage", usagePlugin(usage, applied("usage")));
      server.mount(
        "diagnostics",
        diagnosticsPlugin(
          {
            store: diagnostics,
            exporter,
            about: () => [
              VERSION_LINE,
              `${platform()} ${release()} ${arch()}, Bun ${Bun.version}`,
              ...server
                .mounted()
                .flatMap((plugin) =>
                  plugin.error === undefined
                    ? []
                    : [`plugin ${plugin.name}: ${plugin.error}`],
                ),
            ],
          },
          applied("diagnostics"),
        ),
      );
      server.mount(
        "upgrade",
        upgradePlugin(
          {
            dataDir,
            busy: () => busyAgents(dataDir),
            settings: new SettingStore(db),
            ...options.upgrade,
          },
          applied("upgrade"),
        ),
      );
      server.mount(
        "skills",
        skillFilesPlugin(
          new SkillFileService({ machines, projects, hub }),
          applied("skills"),
        ),
      );
      server.mount("mcp", mcpPlugin({ service: mcp }, applied("mcp")));
      if (acpService !== undefined)
        server.mount("acp", acpPlugin({ service: acpService }, applied("acp")));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `the product plugins did not start: ${[...pending].join(", ")}`,
              ),
            ),
          MOUNT_TIMEOUT_MS,
        );
      });
      try {
        await Promise.race([everyone, late]);
      } finally {
        clearTimeout(timer);
      }
      // Everything the runs need is in place: the queue is looked at now.
      if (options.tasks?.runs !== false) taskRunner.attach();
      if (captainOn) captainSupervisor.start();
    },
  };
}

/**
 * The address a new machine is told to dial when the user does not say. On a host that listens on
 * its tailnet address (or on every interface) and is on a tailnet, its MagicDNS name: what every
 * node of the tailnet can reach. Otherwise the interface it listens on, or the computer's name
 * when that is every interface.
 */
async function defaultDaemonUrl(
  bound: string,
  port: number,
  tailscale: Tailscale | undefined,
): Promise<string> {
  const tailnet = await tailnetDaemonUrl(bound, port, tailscale);
  if (tailnet !== undefined) return tailnet;
  if (bound === "0.0.0.0" || bound === "::")
    return `http://${hostname()}:${port}`;
  return `http://${bound.includes(":") ? `[${bound}]` : bound}:${port}`;
}

/** This host on its tailnet, by MagicDNS name, when it is on one and listens there. */
async function tailnetDaemonUrl(
  bound: string,
  port: number,
  tailscale: Tailscale | undefined,
): Promise<string | undefined> {
  const every = bound === "0.0.0.0" || bound === "::";
  const status = await tailscale?.status();
  if (status === undefined || !(every || status.self.addresses.includes(bound)))
    return undefined;
  const name = status.self.dnsName || status.self.addresses[0];
  if (name === undefined || name === "") return undefined;
  return `http://${name.includes(":") ? `[${name}]` : name}:${port}`;
}

/**
 * Channels: the rules, and the readers that carry them out.
 *
 * - **Who is heard.** A channel reads one platform account's direct messages. A sender who is not
 *   on its list is dropped and counted; the message reaches no conversation. A channel cannot be
 *   enabled with an empty list.
 * - **Where it goes.** A channel is bound to a group, or to Captain's own conversation (kept as a
 *   marker and looked up when a message arrives). A channel added with no target gets a group made
 *   for it, with Captain as its only member. Removing a channel unbinds it and touches no group.
 *   A group that is gone or archived makes the channel `target_unavailable`; nothing is written.
 * - **How it reaches a conversation.** An accepted message is written as a `system` row (never a
 *   `user` row: the user did not type it) with `data.channel` naming the platform and the sender.
 *   `data` is written by the host alone, so a sender cannot set it. The text starts with a line
 *   the host writes (platform, channel name, the sender's name and id), then an empty line, then
 *   the sender's words as they were written: words made to look like that line are below the real
 *   one, and `data.channel` says where the row came from.
 * - **Pictures.** A message with pictures is downloaded only after its sender is let in (a dropped
 *   sender's file is never fetched), and the files are written with the message as attachments
 *   (`deliver`'s `images`). The text after the header is the caption. A picture over
 *   `MAX_IMAGE_BYTES`, or one the platform will not give, is left out and the text says so
 *   (`ChannelFileUnavailableError`); a network failure is retried like any other. The download URL
 *   holds the token like every platform URL: no error or log line made here repeats it.
 * - **Reading.** One reader per enabled channel, started by `start()`. Enabling drops what waited on
 *   the platform; the read position is saved after each message, and the message's id is the
 *   same after a restart, so one is never written twice. A token the platform refuses stops the
 *   reader (`needs_reauth`); a 409, a 429, the target being gone, and any other failure are
 *   retried with backoff.
 * - **Talking back.** A reader that is connected has its bot's command menu set (`/help`,
 *   `/pending`) every time it connects. A `/command` from a listed sender is answered here and
 *   never written to a conversation. Prompts for what waits on a person (`announce`: a task draft,
 *   an agent's question) go, with buttons, to the listed senders of the channels that write into
 *   the conversation they belong to; a press is acknowledged, taken only from a listed sender and
 *   only for that conversation (`decisions.ts` says what a press does), and its buttons come off.
 *   What an agent says in a turn that a channel message started (the reply's thread root is that
 *   message) goes back to that message's sender, in their direct chat (`reply`): plain text, in
 *   pieces under the platform's limit, only while the reader is connected and the sender is still
 *   listed. A turn the user started in eta has no such root, so nothing is sent for it.
 *   In a channel bound to a group, each member has a command, `/to_<alias> words` (`members.ts`
 *   makes the aliases: ASCII, told apart by the end of the member's id, and the same whatever
 *   order the members are listed in). The words are written as any message of the channel is, with
 *   the member named in `mentions`, so the conversation routes them to that member and not to the
 *   steward. The menu is set when the reader connects (and again when the channel's target
 *   changes), not when members come and go; what a full menu leaves out is said in `lastError`.
 *   A press moves the read position the way a message does, so a restart does not read it again.
 *   A reply, acknowledgement or prompt the platform refuses is warned about and does not stop the
 *   reader: a press too old to acknowledge would otherwise be read again forever.
 * - **Network.** Requests go through `safeFetch` with the user's proxy and the config's
 *   `web.privateNetwork` (`setPrivateNetwork`): closed until the user opens it in Settings › Network.
 *   Nothing the service stores, logs or returns holds the token.
 */
import type {
  ChannelLanguage,
  ChannelMessageMark,
  ChannelPlatform,
  ChannelTargetInput,
  ChannelView,
  PrivateNetworkConfig,
} from "@eta/client-contracts";
import type { PrivateNetworkAccess } from "@searxng-js/sex-egress";
import type {
  ChannelAdapter,
  ChannelCallback,
  ChannelCommand,
  ChannelFile,
  ChannelHttp,
  ChannelMessage,
  ChannelPoll,
  ChannelSession,
} from "./adapter";
import type { ChannelDecisions, Prompt, PromptIn } from "./decisions";
import type { GroupMember } from "./members";
import type { ChannelRecord, ChannelStore, StoredTarget } from "./store";
import { Buffer } from "node:buffer";
import { AppError, safeFetch } from "@searxng-js/sex-egress";
import { blockedHere, privateNetworkAccessOf, proxyFor } from "../web/service";
import {
  ChannelAuthError,
  ChannelConflictError,
  ChannelFileUnavailableError,
  ChannelRateLimitedError,
  ChannelTimeoutError,
} from "./adapter";
import { memberCommands } from "./members";
import { phrase } from "./phrases";
import { WeixinLogin } from "./weixin-login";

const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** The largest picture kept: the most the transcript will show of one (Telegram itself gives up to 20 MB). */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** The most bytes of a sender's picture the host takes: a small face, not a photo. */
const MAX_AVATAR_BYTES = 512 * 1024;
/** How long a sender's picture and name, or the lack of them, are kept before the platform is asked again. */
const AVATAR_TTL_MS = 60 * 60_000;
/** How long a failed ask is remembered, so a platform that is down is not asked for every open of a list. */
const AVATAR_FAILED_TTL_MS = 60_000;
/** How often "typing" is shown again while an agent works: Telegram's mark fades in about 5 seconds, WeChat's keepalive is 5. */
const TYPING_BEAT_MS = 4_000;
/** The least a reader waits between two polls, so an answer that comes at once is not asked for again at once. */
const POLL_GAP_MS = 500;
const DEFAULT_BACKOFF_BASE_MS = 2_000;
const DEFAULT_BACKOFF_MAX_MS = 5 * 60_000;
const MAX_NAME = 80;
const MAX_SENDERS = 50;
const MAX_ERROR = 500;
const MAX_SENDER_NAME = 40;
/** How many (block, sender) pairs are remembered as delivered; the oldest are forgotten first. */
const MAX_TOLD = 2_000;
const USER_AGENT = "eta (+https://github.com/0xfe-project/eta)";
/** What a platform shows a toast with: the shortest limit among them (Telegram: 200). */
const MAX_TOAST = 200;
/** The longest description a command in a platform's menu has (Telegram: 256). */
const MAX_COMMAND_DESCRIPTION = 256;

/**
 * The bot's command menu. `/start`, which a platform sends when a person first opens the bot, answers like `/help`.
 * A platform with no buttons also has `/accept` and `/discard`, the way to decide a task draft there,
 * and `/answer`, the way to answer an agent's question.
 */
const commandsIn = (
  language: ChannelLanguage,
  buttons: boolean,
): ChannelCommand[] => [
  { name: "help", description: phrase(language, "helpCommand") },
  { name: "pending", description: phrase(language, "pendingCommand") },
  ...(buttons
    ? []
    : [
        { name: "accept", description: phrase(language, "acceptCommand") },
        { name: "discard", description: phrase(language, "discardCommand") },
        { name: "answer", description: phrase(language, "answerCommand") },
      ]),
];

/** The menu entry of a group member: their real name is not translated. */
const memberEntry = (
  language: ChannelLanguage,
  alias: string,
  member: GroupMember,
): ChannelCommand => ({
  name: alias,
  description: phrase(language, "memberCommand", { name: member.name }).slice(
    0,
    MAX_COMMAND_DESCRIPTION,
  ),
});

export type ChannelFetch = (
  url: string,
  init: {
    method: "GET" | "POST";
    headers: Record<string, string>;
    body: string | Uint8Array | undefined;
    signal: AbortSignal;
  },
) => Promise<Response>;

export interface ChannelServiceOptions {
  store: ChannelStore;
  adapters: readonly ChannelAdapter[];
  /** The group with this id: its name now, and whether it can be written into; undefined when there is none. */
  group: (id: string) => { name: string; usable: boolean } | undefined;
  /** Captain's own conversation, made if it is missing or put back if it is archived; undefined when Captain is off. */
  captain: () => Promise<string | undefined>;
  /** Make a group with Captain as its only member, and return its id. Throws when it cannot (Captain is off, the name is taken). */
  makeGroup: (input: { name: string; goal: string }) => Promise<string>;
  /** The members of a group, in the order they joined; empty when there is no such group. */
  members: (groupId: string) => GroupMember[];
  /** Write one message into a conversation, with its pictures as attachments. The same `clientId` is the same message. */
  deliver: (input: {
    conversationId: string;
    clientId: string;
    text: string;
    images: ChannelFile[];
    /** The members it is for (their agent ids); none sends it to the conversation's steward. */
    mentions: readonly string[];
    data: { channel: ChannelMessageMark };
  }) => Promise<void>;
  /** What a person can decide from a chat: the prompts, and what a button press does. */
  decisions: ChannelDecisions;
  /** Say that the channel list moved. */
  changed: () => void;
  warn: (message: string) => void;
  fetch?: ChannelFetch | undefined;
  /** Let requests reach private addresses with no check at all. Only a test sets it. */
  allowPrivateNetwork?: boolean | undefined;
  timeoutMs?: number | undefined;
  now?: (() => number) | undefined;
  /** False leaves the readers off, and `tick()` runs one round of them. */
  timer?: boolean | undefined;
  backoffBaseMs?: number | undefined;
  backoffMaxMs?: number | undefined;
  /** Test only: the deadline of one request of a WeChat QR login. */
  weixinLoginPollMs?: number | undefined;
}

type Standing =
  | "connecting"
  | "connected"
  | "needs_reauth"
  | "error"
  | "conflict"
  | "target_unavailable";

interface Reader {
  id: string;
  abort: AbortController;
  session: ChannelSession | undefined;
  standing: Standing;
  error: string | null;
  failures: number;
  /** When it may try again. */
  retryAt: number;
  busy: boolean;
  loop: Promise<void> | undefined;
  /** Replies are sent one after another, so what an agent said arrives in the order it said it. */
  outbox: Promise<void>;
  /** Why the last reply was not sent; shown as `lastError` while the reader has no error of its own. */
  sendError: string | null;
  /** What the command menu left out, as of the last connection; shown as `lastError` after the others. */
  menuNote: string | null;
}

/** Nowhere to write the message: the conversation is gone or archived, or Captain is off. */
class TargetUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TargetUnavailableError";
  }
}

/** What became of a file or a message sent to a sender; `reason` is a sentence for the agent, with no token in it. */
export type ChannelFileOutcome =
  | { sent: true; via: string }
  | { sent: false; failed: boolean; reason: string };

export class ChannelService {
  readonly #options: ChannelServiceOptions;
  readonly #store: ChannelStore;
  readonly #adapters: ReadonlyMap<string, ChannelAdapter>;
  readonly #now: () => number;
  readonly #timed: boolean;
  readonly #readers = new Map<string, Reader>();
  /** The pictures (data URLs) and names of senders (null: none, or the ask failed), by channel and sender. In memory only. */
  readonly #avatars = new Map<
    string,
    { until: number; image: string | null; name: string | null }
  >();
  /** The senders "typing" is being shown to, by channel and sender: how many replies are being written for them. */
  readonly #typing = new Map<
    string,
    { count: number; warned: boolean; timer: ReturnType<typeof setInterval> }
  >();
  /** What has reached whom, so that `mirror` sends no block twice to one sender: `told(block, to)`. In memory only. */
  readonly #told = new Set<string>();
  /** The WeChat QR logins: in memory only, and over the same network rules as a reader. */
  readonly weixinLogin: WeixinLogin;

  #started = false;
  #stop = new AbortController();
  #privateNetwork: PrivateNetworkAccess = false;
  #privateNetworkKey = JSON.stringify(undefined);

  constructor(options: ChannelServiceOptions) {
    this.#options = options;
    this.#store = options.store;
    this.#adapters = new Map(
      options.adapters.map((adapter) => [adapter.platform, adapter]),
    );
    this.#now = options.now ?? Date.now;
    this.#timed = options.timer ?? true;
    this.weixinLogin = new WeixinLogin({
      http: this.#http(undefined),
      now: this.#now,
      pollMs: options.weixinLoginPollMs,
    });
  }

  /* ---------------------------------------------------------------- views */

  list(): ChannelView[] {
    return this.#store.list().map((record) => this.#view(record));
  }

  #view(record: ChannelRecord): ChannelView {
    const reader = record.enabled ? this.#readers.get(record.id) : undefined;
    const retrying =
      reader !== undefined &&
      (reader.standing === "error" ||
        reader.standing === "conflict" ||
        reader.standing === "target_unavailable");
    return {
      id: record.id,
      platform: record.platform,
      name: record.name,
      target:
        record.target.kind === "group"
          ? {
              kind: "group",
              id: record.target.id,
              name: this.#options.group(record.target.id)?.name ?? "(deleted)",
            }
          : { kind: "captain" },
      language: record.language,
      allowedSenders: record.allowedSenders,
      senderNames: record.senderNames,
      ...(record.baseUrl === null ? {} : { baseUrl: record.baseUrl }),
      mirror: record.mirror,
      enabled: record.enabled,
      tokenSet: true,
      status: !record.enabled ? "disabled" : (reader?.standing ?? "connecting"),
      lastMessageAt: record.lastMessageAt,
      lastError: record.enabled
        ? (reader?.error ?? reader?.sendError ?? reader?.menuNote ?? null)
        : null,
      retryAt: retrying ? reader.retryAt : null,
      droppedCount: record.droppedCount,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  /** `language` from untrusted JSON: one of the two, or absent. */
  #language(value: string | undefined): ChannelLanguage | undefined {
    if (value === undefined) return undefined;
    if (value === "zh" || value === "en") return value;
    throw new Error('language must be "zh" or "en"');
  }

  #existing(id: string): ChannelRecord {
    const record = this.#store.get(id);
    if (record === undefined) throw new Error(`no such channel: ${id}`);
    return record;
  }

  /* ---------------------------------------------------------------- actions */

  async add(input: {
    platform: string;
    name: string;
    token: string;
    allowedSenders: readonly string[];
    senderNames?: Readonly<Record<string, string>> | undefined;
    target: ChannelTargetInput | undefined;
    language?: string | undefined;
    baseUrl?: string | undefined;
    mirror?: boolean | undefined;
    enabled: boolean;
  }): Promise<ChannelView> {
    const adapter = this.#adapter(input.platform);
    const allowedSenders = this.#senders(adapter, input.allowedSenders);
    const senderNames = this.#senderNames(allowedSenders, input.senderNames);
    if (input.enabled && allowedSenders.length === 0)
      throw new Error("Add at least one sender before enabling the channel");
    const name = this.#name(input.name);
    const token = adapter.parseToken(input.token);
    const baseUrl = this.#baseUrl(adapter, input.baseUrl);
    const given =
      input.target === undefined
        ? undefined
        : await this.#checked(input.target);
    // Everything that can be refused has been: a group made now is not left without a channel.
    const target: StoredTarget = given ?? {
      kind: "group",
      id: await this.#options.makeGroup({
        name: `${adapter.name} · ${name}`,
        goal: `Direct messages sent to the ${adapter.name} account "${name}" are written here.`,
      }),
    };
    const record = this.#store.create({
      platform: adapter.platform as ChannelPlatform,
      name,
      token,
      allowedSenders,
      senderNames,
      target,
      language: this.#language(input.language) ?? "en",
      baseUrl,
      mirror: input.mirror ?? false,
      enabled: input.enabled,
    });
    this.#sync();
    this.#options.changed();
    return this.#view(record);
  }

  async update(
    id: string,
    patch: {
      name?: string | undefined;
      token?: string | undefined;
      allowedSenders?: readonly string[] | undefined;
      senderNames?: Readonly<Record<string, string>> | undefined;
      target?: ChannelTargetInput | undefined;
      language?: string | undefined;
      baseUrl?: string | undefined;
      mirror?: boolean | undefined;
    },
  ): Promise<ChannelView> {
    const current = this.#existing(id);
    const adapter = this.#adapter(current.platform);
    const allowedSenders =
      patch.allowedSenders === undefined
        ? undefined
        : this.#senders(adapter, patch.allowedSenders);
    if (current.enabled && allowedSenders?.length === 0)
      throw new Error(
        "A channel that is on needs at least one sender; turn it off first",
      );
    // Names stay as they are unless the client sends them; a sender taken off the list loses its.
    const senderNames =
      patch.senderNames === undefined && allowedSenders === undefined
        ? undefined
        : this.#senderNames(
            allowedSenders ?? current.allowedSenders,
            patch.senderNames ?? current.senderNames,
          );
    const token =
      patch.token === undefined ? undefined : adapter.parseToken(patch.token);
    const target =
      patch.target === undefined
        ? undefined
        : await this.#checked(patch.target);
    const language = this.#language(patch.language);
    const given =
      patch.baseUrl === undefined
        ? undefined
        : this.#baseUrl(adapter, patch.baseUrl);
    // An address it already has is not a change, so it does not start the reader over.
    const baseUrl = given === current.baseUrl ? undefined : given;
    const record = this.#store.update(id, {
      ...(patch.name === undefined ? {} : { name: this.#name(patch.name) }),
      ...(token === undefined ? {} : { token }),
      ...(allowedSenders === undefined ? {} : { allowedSenders }),
      ...(senderNames === undefined ? {} : { senderNames }),
      ...(target === undefined ? {} : { target }),
      ...(language === undefined ? {} : { language }),
      ...(baseUrl === undefined ? {} : { baseUrl }),
      ...(patch.mirror === undefined ? {} : { mirror: patch.mirror }),
    })!;
    // A new token or gateway is another account: its reader starts over.
    if (token !== undefined || baseUrl !== undefined) {
      this.#drop(id);
      this.#forgetAvatars(id);
    }
    // A new target has other members and a new language other words: the reader connects again,
    // which sets the command menu again.
    else if (
      target !== undefined ||
      (language !== undefined && language !== current.language)
    ) {
      const reader = this.#readers.get(id);
      if (reader !== undefined) reader.session = undefined;
    }
    this.#sync();
    this.#options.changed();
    return this.#view(record);
  }

  async setEnabled(id: string, enabled: boolean): Promise<ChannelView> {
    const current = this.#existing(id);
    if (current.enabled === enabled) return this.#view(current);
    if (enabled && current.allowedSenders.length === 0)
      throw new Error("Add at least one sender before enabling the channel");
    const record = this.#store.update(id, { enabled })!;
    if (!enabled) this.#drop(id);
    this.#sync();
    this.#options.changed();
    return this.#view(record);
  }

  remove(id: string): void {
    this.#existing(id);
    this.#drop(id);
    this.#forgetAvatars(id);
    this.#store.delete(id);
    this.#options.changed();
  }

  /**
   * The picture a sender of a channel has on the platform, as a data URL, and the name they go by
   * there; each null when there is none, the platform keeps it hidden or cannot give one (WeChat
   * has neither), or the ask failed. A failure is logged and not thrown: the client draws the
   * platform's logo and the name it already knows. Both are kept in memory, and a failed ask for a
   * minute, so opening a member list does not ask the platform each time.
   */
  async senderAvatar(
    channelId: string,
    senderId: string,
  ): Promise<{ image: string | null; name: string | null }> {
    const record = this.#existing(channelId);
    const adapter = this.#adapter(record.platform);
    // The form asks about a sender it has just typed, before the list is saved.
    adapter.parseSender(senderId);
    if (adapter.avatar === undefined && adapter.displayName === undefined)
      return { image: null, name: null };
    const key = `${channelId}\n${senderId}`;
    const now = this.#now();
    const kept = this.#avatars.get(key);
    if (kept !== undefined && kept.until > now)
      return { image: kept.image, name: kept.name };
    const token = this.#store.token(channelId);
    let failed = false;
    // One part failing leaves the other: the platform may give a name and no picture.
    const ask = async <T>(
      what: string,
      load: (token: string) => Promise<T>,
    ) => {
      try {
        if (token === undefined)
          throw new Error("The saved token cannot be read on this host");
        return await load(token);
      } catch (error) {
        failed = true;
        this.#options.warn(
          `[eta] channel ${channelId}: no ${what} for a sender: ${scrub(error instanceof Error ? error.message : String(error), token)}`,
        );
        return undefined;
      }
    };
    const http = this.#http(undefined);
    const [found, name] = await Promise.all([
      adapter.avatar === undefined
        ? undefined
        : ask("picture", (token) =>
            adapter.avatar!({
              token,
              http,
              senderId,
              maxBytes: MAX_AVATAR_BYTES,
            }),
          ),
      adapter.displayName === undefined
        ? undefined
        : ask("name", (token) =>
            adapter.displayName!({ token, http, senderId }),
          ),
    ]);
    const image =
      found === undefined
        ? null
        : `data:${found.contentType};base64,${Buffer.from(found.bytes).toString("base64")}`;
    const entry = {
      until: now + (failed ? AVATAR_FAILED_TTL_MS : AVATAR_TTL_MS),
      image,
      name: name ?? null,
    };
    for (const [other, kept] of this.#avatars)
      if (kept.until <= now) this.#avatars.delete(other);
    this.#avatars.set(key, entry);
    return { image: entry.image, name: entry.name };
  }

  #forgetAvatars(channelId: string): void {
    for (const key of this.#avatars.keys())
      if (key.startsWith(`${channelId}\n`)) this.#avatars.delete(key);
  }

  #adapter(platform: string): ChannelAdapter {
    const adapter = this.#adapters.get(platform);
    if (adapter === undefined) throw new Error(`unknown platform: ${platform}`);
    return adapter;
  }

  /** `baseUrl` from untrusted JSON: the address as the platform wants it; a platform with no address refuses one. */
  #baseUrl(
    adapter: ChannelAdapter,
    raw: string | undefined,
  ): string | undefined {
    if (adapter.parseBaseUrl === undefined) {
      if (raw !== undefined)
        throw new Error(`${adapter.name} has no gateway address to set`);
      return undefined;
    }
    return adapter.parseBaseUrl(raw);
  }

  #name(raw: string): string {
    const name = raw.trim();
    if (name === "") throw new Error("A channel needs a name");
    if (name.length > MAX_NAME)
      throw new Error(`The name is longer than ${MAX_NAME} characters`);
    return name;
  }

  #senders(adapter: ChannelAdapter, raw: readonly string[]): string[] {
    const senders = [
      ...new Set(raw.map((sender) => adapter.parseSender(sender))),
    ];
    if (senders.length > MAX_SENDERS)
      throw new Error(`A channel hears at most ${MAX_SENDERS} senders`);
    return senders;
  }

  /**
   * The names a client gives to senders, from untrusted JSON: only for senders on the list (the rest
   * are dropped), each one line of at most 40 characters once trimmed, and a blank one is no name.
   */
  #senderNames(
    allowed: readonly string[],
    raw: Readonly<Record<string, string>> | undefined,
  ): Record<string, string> {
    const names: Record<string, string> = {};
    for (const [id, given] of Object.entries(raw ?? {})) {
      if (!allowed.includes(id)) continue;
      const name = given.trim();
      if (name === "") continue;
      if (/[\p{C}\u2028\u2029]/u.test(name))
        throw new Error("A sender's name is one line");
      if (name.length > MAX_SENDER_NAME)
        throw new Error(
          `A sender's name is longer than ${MAX_SENDER_NAME} characters`,
        );
      names[id] = name;
    }
    return names;
  }

  /** A target a client names must be there to be written into. */
  async #checked(target: ChannelTargetInput): Promise<StoredTarget> {
    if (target.kind === "captain") {
      if ((await this.#options.captain()) === undefined)
        throw new Error(
          "Captain is off, so its conversation cannot be a target",
        );
      return { kind: "captain" };
    }
    const group = this.#options.group(target.id);
    if (group === undefined || !group.usable)
      throw new Error(`no such group (or it is archived): ${target.id}`);
    return { kind: "group", id: target.id };
  }

  /** The conversation a message goes into now; throws `TargetUnavailableError` when there is none. */
  async #conversationOf(target: StoredTarget): Promise<string> {
    if (target.kind === "captain") {
      const id = await this.#options.captain();
      if (id === undefined)
        throw new TargetUnavailableError(
          "Captain's conversation is not available (Captain is off)",
        );
      return id;
    }
    this.#groupOpen(target.id);
    return target.id;
  }

  #groupOpen(id: string): void {
    if (this.#options.group(id)?.usable !== true)
      throw new TargetUnavailableError(
        "The target group no longer exists or is archived",
      );
  }

  /* ---------------------------------------------------------------- network */

  /** Apply the config's `web.privateNetwork` to the requests that start from now on. */
  setPrivateNetwork(config: PrivateNetworkConfig | undefined): void {
    const next = privateNetworkAccessOf(config);
    if (next.key === this.#privateNetworkKey) return;
    this.#privateNetworkKey = next.key;
    this.#privateNetwork = next.access;
  }

  /** The request function of one reader: it stops with the reader and with the service. */
  #httpFor(reader: Reader): ChannelHttp {
    return this.#http(reader.abort.signal);
  }

  /** The request function: it stops with `owner` (when there is one) and with the service. */
  #http(owner: AbortSignal | undefined): ChannelHttp {
    return async (url, init = {}) => {
      const timeoutMs =
        init.timeoutMs ?? this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = AbortSignal.any([
        timeout,
        ...(owner === undefined ? [] : [owner]),
        this.#stop.signal,
      ]);
      const method = init.method ?? "GET";
      const headers = init.headers ?? {};
      try {
        if (this.#options.fetch !== undefined) {
          const response = await this.#options.fetch(url, {
            method,
            headers,
            body: init.body,
            signal,
          });
          return httpResponse(
            response.status,
            new Uint8Array(await response.arrayBuffer()),
            response.headers,
          );
        }
        const response = await safeFetch(url, {
          method,
          headers,
          // `safeFetch` hands the body to `fetch` as it is, so the bytes of an upload go through
          // unchanged; its type only says string.
          ...(init.body === undefined ? {} : { body: init.body as string }),
          signal,
          allowPrivateNetwork:
            this.#options.allowPrivateNetwork === true
              ? true
              : this.#privateNetwork,
          proxy: proxyFor(url),
          userAgent: USER_AGENT,
          maxBodyBytes: init.maxBytes ?? MAX_BODY_BYTES,
        });
        return httpResponse(response.status, response.body, response.headers);
      } catch (error) {
        if (timeout.aborted && owner?.aborted !== true)
          throw new ChannelTimeoutError(
            `Request timed out after ${timeoutMs} ms`,
          );
        // A file past the size the caller asked for: a fixed message, as the library's holds no URL either.
        if (
          init.maxBytes !== undefined &&
          AppError.isInstance(error) &&
          error.code === "RESPONSE_TOO_LARGE"
        )
          throw new ChannelFileUnavailableError(
            `image not saved: over the ${MAX_IMAGE_BYTES / (1024 * 1024)} MB the host keeps`,
          );
        throw blockedHere(error);
      }
    };
  }

  /* ---------------------------------------------------------------- readers */

  start(): void {
    this.#started = true;
    this.#stop = new AbortController();
    this.#sync();
  }

  async stop(): Promise<void> {
    this.#started = false;
    this.#stop.abort(new Error("channels stopped"));
    const loops = [...this.#readers.values()].flatMap((reader) =>
      reader.loop === undefined ? [] : [reader.loop],
    );
    for (const reader of this.#readers.values()) reader.abort.abort();
    this.#readers.clear();
    this.weixinLogin.close();
    for (const entry of this.#typing.values()) clearInterval(entry.timer);
    this.#typing.clear();
    await Promise.allSettled(loops);
  }

  /** One round of every reader that may run now (what the readers do on their own when the timer is on). */
  async tick(): Promise<void> {
    await Promise.allSettled(
      [...this.#readers.values()].map((reader) => this.#step(reader)),
    );
  }

  /** A reader for each enabled channel, and none for the others. */
  #sync(): void {
    if (!this.#started) return;
    const enabled = new Set<string>();
    for (const record of this.#store.list()) {
      if (!record.enabled) continue;
      enabled.add(record.id);
      if (this.#readers.has(record.id)) continue;
      const reader: Reader = {
        id: record.id,
        abort: new AbortController(),
        session: undefined,
        standing: "connecting",
        error: null,
        failures: 0,
        retryAt: 0,
        busy: false,
        loop: undefined,
        outbox: Promise.resolve(),
        sendError: null,
        menuNote: null,
      };
      this.#readers.set(record.id, reader);
      if (this.#timed) reader.loop = this.#run(reader);
    }
    for (const id of this.#readers.keys()) if (!enabled.has(id)) this.#drop(id);
  }

  #drop(id: string): void {
    this.#readers.get(id)?.abort.abort();
    this.#readers.delete(id);
  }

  async #run(reader: Reader): Promise<void> {
    while (!reader.abort.signal.aborted) {
      await this.#step(reader);
      await sleep(
        Math.max(POLL_GAP_MS, reader.retryAt - this.#now()),
        reader.abort.signal,
      );
    }
  }

  async #step(reader: Reader): Promise<void> {
    if (
      reader.busy ||
      reader.abort.signal.aborted ||
      reader.standing === "needs_reauth" ||
      this.#now() < reader.retryAt
    )
      return;
    reader.busy = true;
    const before = this.#mark(reader);
    const outcome = { touched: false };
    let token: string | undefined;
    try {
      const record = this.#store.get(reader.id);
      if (record === undefined || !record.enabled) return;
      // A group that cannot be written into is seen before asking the platform for anything.
      if (record.target.kind === "group") this.#groupOpen(record.target.id);
      token = this.#store.token(reader.id);
      if (token === undefined)
        throw new ChannelAuthError(
          "The saved token cannot be read on this host; enter it again",
        );
      if (reader.session === undefined) {
        const session = await this.#adapter(record.platform).open({
          token,
          baseUrl: record.baseUrl ?? undefined,
          cursor: record.cursor,
          http: this.#httpFor(reader),
          warn: (message) =>
            this.#options.warn(
              `[eta] channel ${reader.id}: ${scrub(message, token)}`,
            ),
        });
        const adapter = this.#adapter(record.platform);
        const { commands, left } = this.#menuOf(record, adapter.maxCommands);
        await session.setCommands(commands);
        reader.menuNote =
          left === 0
            ? null
            : `The command menu holds ${adapter.maxCommands} commands: ${left} group member(s) have none`;
        reader.session = session;
      }
      let cursor = record.cursor;
      if (cursor === null) {
        cursor = await reader.session.baseline();
        if (reader.abort.signal.aborted) return;
        this.#store.setCursor(reader.id, cursor);
      }
      const poll = await reader.session.poll(cursor);
      if (reader.abort.signal.aborted) return;
      await this.#receive(
        reader,
        reader.session,
        record.platform,
        poll,
        outcome,
      );
      this.#settle(reader, "connected", null);
    } catch (error) {
      if (reader.abort.signal.aborted) return;
      this.#fail(reader, error, token);
    } finally {
      reader.busy = false;
      if (outcome.touched || this.#mark(reader) !== before)
        this.#options.changed();
    }
  }

  /** What a view shows of a reader, to see whether it moved. */
  #mark(reader: Reader): string {
    return JSON.stringify([
      reader.standing,
      reader.error,
      reader.retryAt,
      reader.sendError,
      reader.menuNote,
    ]);
  }

  #settle(reader: Reader, standing: Standing, error: string | null): void {
    reader.standing = standing;
    reader.error = error;
    reader.failures = 0;
    reader.retryAt = 0;
  }

  /** Writes what a poll returned; `outcome.touched` says a message was written or dropped. */
  async #receive(
    reader: Reader,
    session: ChannelSession,
    platform: ChannelPlatform,
    poll: ChannelPoll,
    outcome: { touched: boolean },
  ): Promise<void> {
    for (const message of poll.events) {
      if (reader.abort.signal.aborted) return;
      // The list is read for each message: an edit applies to the next one.
      const record = this.#store.get(reader.id);
      if (record === undefined || !record.enabled) return;
      outcome.touched = true;
      if (!record.allowedSenders.includes(message.senderId)) {
        this.#store.recordDropped(reader.id, message.cursor);
        continue;
      }
      if (message.kind === "callback") {
        await this.#pressed(reader, session, record, message);
        this.#store.setCursor(reader.id, message.cursor);
        continue;
      }
      if (message.command !== undefined) {
        await this.#command(reader, session, record, message);
        this.#store.setCursor(reader.id, message.cursor);
        continue;
      }
      const conversationId = await this.#conversationOf(record.target);
      // Only now, with the sender let in and the target open, is anything downloaded.
      const { images, notes } = await fetchImages(message);
      if (reader.abort.signal.aborted) return;
      await this.#write(reader, record, message, conversationId, {
        text: [...notes, message.text].filter((line) => line !== "").join("\n"),
        images,
        mentions: [],
      });
    }
    if (!reader.abort.signal.aborted)
      this.#store.setCursor(reader.id, poll.cursor);
  }

  /** What a listed sender wrote, as the conversation gets it: the host's header line, then their words. */
  async #write(
    reader: Reader,
    record: ChannelRecord,
    message: ChannelMessage,
    conversationId: string,
    input: { text: string; images: ChannelFile[]; mentions: readonly string[] },
  ): Promise<void> {
    // The name the user gave comes before the one the platform reports.
    const senderName =
      record.senderNames[message.senderId] ?? message.senderName;
    await this.#options.deliver({
      conversationId,
      clientId: `channel-${reader.id}-${message.id}`,
      images: input.images,
      mentions: input.mentions,
      text: externalText(
        record.platform,
        record.name,
        message.senderId,
        senderName,
        input.text,
      ),
      data: {
        channel: {
          channelId: reader.id,
          platform: record.platform,
          senderId: message.senderId,
          senderName: nameOf(senderName),
        },
      },
    });
    this.#store.recordMessage(reader.id, message.cursor);
  }

  /** The bot's command menu for a channel: the built-in commands, then one for each member of its group that fits. */
  #menuOf(
    record: ChannelRecord,
    max: number,
  ): { commands: ChannelCommand[]; left: number } {
    const members =
      record.target.kind === "group"
        ? memberCommands(this.#options.members(record.target.id))
        : [];
    const builtIn = commandsIn(
      record.language,
      this.#adapter(record.platform).buttons !== false,
    );
    const room = Math.max(0, max - builtIn.length);
    return {
      commands: [
        ...builtIn,
        ...members
          .slice(0, room)
          .map(({ alias, member }) =>
            memberEntry(record.language, alias, member),
          ),
      ],
      left: Math.max(0, members.length - room),
    };
  }

  /**
   * `/to_<alias> words`: the words go into the channel's group for that member, written as any
   * message of the channel is, and they are read by that member and not by the steward. A member
   * who is no longer in the group, or no words, is answered here and nothing is written.
   */
  async #toMember(
    reader: Reader,
    session: ChannelSession,
    record: ChannelRecord,
    message: ChannelMessage,
    command: { name: string; args: string },
  ): Promise<void> {
    const conversationId = await this.#conversationOf(record.target);
    const named = memberCommands(this.#options.members(conversationId)).find(
      ({ alias }) => alias === command.name,
    );
    if (named === undefined) {
      await this.#say(
        reader,
        session,
        message.senderId,
        phrase(record.language, "memberGone"),
      );
      return;
    }
    if (command.args === "") {
      await this.#say(
        reader,
        session,
        message.senderId,
        phrase(record.language, "memberUsage", { alias: named.alias }),
      );
      return;
    }
    await this.#write(reader, record, message, conversationId, {
      text: command.args,
      images: [],
      mentions: [named.member.id],
    });
  }

  /** A command from a listed sender: answered here, written nowhere. */
  async #command(
    reader: Reader,
    session: ChannelSession,
    record: ChannelRecord,
    message: ChannelMessage,
  ): Promise<void> {
    const name = message.command?.name;
    const buttons = this.#adapter(record.platform).buttons !== false;
    if (
      message.command !== undefined &&
      name?.startsWith("to_") === true &&
      record.target.kind === "group"
    ) {
      await this.#toMember(reader, session, record, message, message.command);
      return;
    }
    if (name === "pending") {
      const prompts = this.#options.decisions.pending(
        await this.#conversationOf(record.target),
      );
      if (prompts.length === 0)
        await this.#say(
          reader,
          session,
          message.senderId,
          phrase(record.language, "nothingWaiting"),
        );
      for (const prompt of prompts) {
        const said = prompt(record.language, buttons, !buttons);
        await this.#say(
          reader,
          session,
          message.senderId,
          said.text,
          said.buttons,
        );
      }
      return;
    }
    if (!buttons && (name === "accept" || name === "discard")) {
      let told: string;
      try {
        told = await this.#options.decisions.decideByCode(
          name,
          message.command?.args.split(/\s+/)[0] ?? "",
          await this.#conversationOf(record.target),
          record.language,
        );
      } catch (error) {
        told = error instanceof Error ? error.message : String(error);
      }
      await this.#say(reader, session, message.senderId, told);
      return;
    }
    if (!buttons && name === "answer") {
      let told: string;
      try {
        told = await this.#options.decisions.answerByCode(
          message.command?.args ?? "",
          await this.#conversationOf(record.target),
          record.language,
        );
      } catch (error) {
        told = error instanceof Error ? error.message : String(error);
      }
      await this.#say(reader, session, message.senderId, told);
      return;
    }
    const known = name === "help" || name === "start";
    await this.#say(
      reader,
      session,
      message.senderId,
      [
        ...(known
          ? []
          : [phrase(record.language, "noCommand", { name: name ?? "" }), ""]),
        ...(this.#adapter(record.platform).commandMenu === false
          ? [phrase(record.language, "noMenu"), ""]
          : []),
        phrase(record.language, "commands"),
        ...[
          ...commandsIn(record.language, buttons),
          ...(record.target.kind === "group"
            ? memberCommands(this.#options.members(record.target.id)).map(
                ({ alias, member }) =>
                  memberEntry(record.language, alias, member),
              )
            : []),
        ].map((command) => `/${command.name} - ${command.description}`),
        "",
        phrase(record.language, "anythingElse", { name: record.name }),
      ].join("\n"),
    );
  }

  /** A button press from a listed sender, for the conversation the channel writes into. */
  async #pressed(
    reader: Reader,
    session: ChannelSession,
    record: ChannelRecord,
    press: ChannelCallback,
  ): Promise<void> {
    const conversationId = await this.#conversationOf(record.target);
    let told: string;
    try {
      told = await this.#options.decisions.decide(
        press.data,
        conversationId,
        record.language,
      );
    } catch (error) {
      told = error instanceof Error ? error.message : String(error);
    }
    await this.#safely(reader, "acknowledging a button", () =>
      session.answer(press.callbackId, told.slice(0, MAX_TOAST)),
    );
    await this.#safely(reader, "taking buttons off a message", () =>
      session.clearButtons(press.senderId, press.messageRef),
    );
  }

  async #say(
    reader: Reader,
    session: ChannelSession,
    to: string,
    text: string,
    buttons?: Prompt["buttons"],
  ): Promise<void> {
    await this.#safely(reader, "sending a message", () =>
      session.send(to, text, buttons),
    );
  }

  /**
   * Offer a prompt to the listed senders of every channel that writes into `target` and is
   * connected. Never throws: a sender the platform refuses is warned about.
   */
  async announce(target: StoredTarget, prompt: PromptIn): Promise<void> {
    for (const reader of [...this.#readers.values()]) {
      const record = this.#store.get(reader.id);
      const session = reader.session;
      if (record === undefined || !record.enabled || session === undefined)
        continue;
      if (!sameTarget(record.target, target)) continue;
      const buttons = this.#adapter(record.platform).buttons !== false;
      const said = prompt(record.language, buttons, !buttons);
      for (const sender of record.allowedSenders)
        await this.#say(reader, session, sender, said.text, said.buttons);
    }
  }

  /**
   * An agent's words, written in answer to a message this channel brought in, go back to that
   * message's sender: to their direct chat, and to nobody else on the list or off it. They are sent
   * only while the reader is connected, the sender is still listed, and the channel still writes into
   * `target`. Plain text, in as many messages as the platform's limit needs. Never throws: a send
   * the platform refuses is kept as the channel's `lastError` and is not tried again, and the
   * reader goes on reading.
   *
   * `speaker` is the name the agent has now. In a group of two or more agents (counted as the reply
   * goes out) each message starts with a line `<speaker>：`, so a reader can tell the agents apart;
   * the line counts in the platform's limit. With no `speaker`, or in Captain's conversation or a
   * group of one agent, the words go as they are. A `block` names these words (the reply's id and
   * what part of it): once they are sent, `mirror` does not send the same block to this sender again.
   */
  reply(
    target: StoredTarget,
    to: { channelId: string; senderId: string },
    text: string,
    speaker?: string,
    block?: string,
  ): Promise<void> {
    const audience = this.#audience(target, to);
    if (typeof audience === "string") return Promise.resolve();
    const { reader, record, session } = audience;
    const parts = this.#pieces(record, target, text, speaker);
    if (parts.length === 0) return Promise.resolve();
    return this.#enqueue(reader, () =>
      this.#sendParts(reader, session, to.senderId, parts),
    ).then((failure) => {
      if (failure === undefined) this.#delivered(block, to);
    });
  }

  /**
   * Every channel as Captain finds one: by its id or the name the user gave it. With where it
   * writes, how many accounts are on its list, and `unavailable`: why nothing can be sent through it
   * to what it writes into now (it is off, not connected, has no account), or undefined.
   */
  named(): {
    id: string;
    name: string;
    platform: ChannelPlatform;
    target: StoredTarget;
    accounts: number;
    unavailable: string | undefined;
  }[] {
    return this.#store.list().map((record) => {
      const reachable = this.accounts(record.target, record.id);
      return {
        id: record.id,
        name: record.name,
        platform: record.platform,
        target: record.target,
        accounts: record.allowedSenders.length,
        unavailable: typeof reachable === "string" ? reachable : undefined,
      };
    });
  }

  /** Why `reply`, `sendFile` and `push` cannot reach this sender now, or undefined when they can. */
  unreachable(
    target: StoredTarget,
    to: { channelId: string; senderId: string },
  ): string | undefined {
    const audience = this.#audience(target, to);
    return typeof audience === "string" ? audience : undefined;
  }

  /**
   * The accounts a message to this channel can go to now: the ids on its list, or why there is no
   * such account (the channel is off, not connected, or writes somewhere else than `target`, or its
   * list is empty).
   */
  accounts(
    target: StoredTarget,
    channelId: string,
  ): readonly string[] | string {
    const senders = this.#store.get(channelId)?.allowedSenders ?? [];
    if (senders.length === 0 && this.#store.get(channelId) !== undefined)
      return "the channel has no account on its list";
    const audience = this.#audience(target, {
      channelId,
      senderId: senders[0] ?? "",
    });
    return typeof audience === "string" ? audience : senders;
  }

  /** What a listed sender is called: the name the user gave, else the platform's, else the id. */
  async nameOf(channelId: string, senderId: string): Promise<string> {
    const given = this.#store.get(channelId)?.senderNames[senderId];
    if (given !== undefined) return given;
    return (await this.senderAvatar(channelId, senderId)).name ?? senderId;
  }

  /**
   * Every account a message to `target` can go to now: the listed senders of each enabled, connected
   * channel that writes into it (only `only`, when given). Nothing is asked of the platform.
   */
  listed(
    target: StoredTarget,
    only?: string,
  ): { channelId: string; senderId: string }[] {
    const found: { channelId: string; senderId: string }[] = [];
    for (const record of this.#store.list()) {
      if (only !== undefined && record.id !== only) continue;
      const first = record.allowedSenders[0];
      if (first === undefined) continue;
      if (
        typeof this.#audience(target, {
          channelId: record.id,
          senderId: first,
        }) === "string"
      )
        continue;
      for (const senderId of record.allowedSenders)
        found.push({ channelId: record.id, senderId });
    }
    return found;
  }

  /** The same accounts, with the name each goes by. */
  async candidates(
    target: StoredTarget,
    only?: string,
  ): Promise<{ channelId: string; senderId: string; name: string }[]> {
    return await Promise.all(
      this.listed(target, only).map(async (account) => ({
        ...account,
        name: await this.nameOf(account.channelId, account.senderId),
      })),
    );
  }

  /**
   * A message that answers nothing, to one listed sender's direct chat: what Captain sends on its
   * own. It is sent under the conditions of `reply` and in its queue, and `speaker` names the
   * sender of the words the same way. Unlike `reply`, what became of it is the answer: sent, or why
   * not (the platform's refusal is also the channel's `lastError`). Never throws.
   */
  async push(
    target: StoredTarget,
    to: { channelId: string; senderId: string },
    text: string,
    speaker?: string,
    block?: string,
  ): Promise<ChannelFileOutcome> {
    const audience = this.#audience(target, to);
    if (typeof audience === "string")
      return { sent: false, failed: false, reason: audience };
    const { reader, record, session } = audience;
    const parts = this.#pieces(record, target, text, speaker);
    if (parts.length === 0)
      return { sent: false, failed: false, reason: "there is nothing to send" };
    const failure = await this.#enqueue(reader, () =>
      this.#sendParts(reader, session, to.senderId, parts),
    );
    if (failure === undefined) this.#delivered(block, to);
    return failure === undefined
      ? { sent: true, via: this.#adapter(record.platform).name }
      : { sent: false, failed: true, reason: failure };
  }

  /** A text in the messages the platform takes, each with the speaker's name in front when there is one. */
  #pieces(
    record: ChannelRecord,
    target: StoredTarget,
    text: string,
    speaker: string | undefined,
  ): string[] {
    return this.#split(record, this.#lead(target, speaker), text);
  }

  /** A text in the messages the platform takes, each starting with `lead`. */
  #split(record: ChannelRecord, lead: string, text: string): string[] {
    const adapter = this.#adapter(record.platform);
    return (
      adapter.pieces?.(text, lead, adapter.maxText) ??
      splitText(text, adapter.maxText - lead.length).map((part) => lead + part)
    );
  }

  /**
   * A file an agent sends, to the sender whose message started its turn, under the same rules as
   * `reply` (the reader connected, the sender still listed, the channel still writing into
   * `target`) and in the same queue, so it arrives where the agent put it among its words. The
   * caption is plain text, with the speaker's name in front in a group of two or more agents (alone
   * when there is no caption). A platform that cannot send files gets one line saying so, in the
   * channel's language. Never throws: a platform's refusal is the channel's `lastError` and the
   * outcome, and the reader goes on reading.
   */
  async sendFile(
    target: StoredTarget,
    to: { channelId: string; senderId: string },
    file: ChannelFile,
    caption: string,
    speaker?: string,
    block?: string,
  ): Promise<ChannelFileOutcome> {
    const audience = this.#audience(target, to);
    if (typeof audience === "string")
      return { sent: false, failed: false, reason: audience };
    const { reader, record, session } = audience;
    const adapter = this.#adapter(record.platform);
    const lead = this.#lead(target, speaker);
    const send = session.sendFile;
    if (send === undefined) {
      const notice =
        lead +
        phrase(record.language, "fileUnsupported", {
          file: nameOf(file.name, MAX_NAME),
        });
      await this.#enqueue(reader, () =>
        this.#sendParts(reader, session, to.senderId, [notice]),
      );
      // The line said where the file is; `mirror` does not say it again.
      this.#delivered(block, to);
      return {
        sent: false,
        failed: false,
        reason: `${adapter.name} cannot receive files from eta yet`,
      };
    }
    const failure = await this.#enqueue(reader, () =>
      this.#deliver(reader, "file", () =>
        send(to.senderId, file, (lead + caption).trimEnd()),
      ),
    );
    if (failure === undefined) this.#delivered(block, to);
    return failure === undefined
      ? { sent: true, via: adapter.name }
      : { sent: false, failed: true, reason: failure };
  }

  /**
   * An agent's words, or what Captain posted, to every sender on the list of each channel that has
   * `mirror` on, is enabled, connected and writes into `target`; the same rules as `reply` and its
   * queue, and nothing waits for a channel that is not connected. A sender that already has this
   * `block` (`reply`, `push` or `sendFile` sent it, or an earlier `mirror`) is skipped, so nobody is
   * sent a block twice. Never throws: a send the platform refuses is the channel's `lastError`.
   * Resolves to how many senders it sent to.
   */
  async mirrorText(
    target: StoredTarget,
    block: string,
    text: string,
    speaker?: string,
  ): Promise<number> {
    return await this.#mirror(
      target,
      block,
      async (reader, record, session, to) => {
        const parts = this.#pieces(record, target, text, speaker);
        if (parts.length === 0) return "none";
        const failure = await this.#enqueue(reader, () =>
          this.#sendParts(reader, session, to, parts),
        );
        return failure === undefined ? "sent" : "none";
      },
    );
  }

  /**
   * A file an agent sent, to the same senders and on the same terms as `mirrorText`. A sender the
   * file cannot go to (the platform sends no files, or refuses this one) is sent one line that names
   * the file instead, in the channel's language.
   */
  async mirrorFile(
    target: StoredTarget,
    block: string,
    file: ChannelFile,
    caption: string,
    speaker?: string,
  ): Promise<number> {
    return await this.#mirrorFile(
      target,
      block,
      file.name,
      () => Promise.resolve(file),
      caption,
      speaker,
    );
  }

  /**
   * What a person wrote, to the same senders and on the same terms as `mirrorText`: first the words,
   * under a line that says who wrote them (`from`, in the channel's language), then each file in
   * order. `from` is the user in eta, or a sender of a channel: that channel (all of its accounts)
   * is left out, since they wrote it there. A file that cannot be read or sent is one line that
   * names it, as in `mirrorFile`. The blocks are `<messageId>:text` and `<messageId>:file:<index>`,
   * so a message told twice reaches nobody twice. What is sent here is not read back as a message.
   */
  async mirrorUser(
    target: StoredTarget,
    messageId: string,
    from: { eta: true } | { channelId: string; platform: string; name: string },
    text: string,
    files: readonly { name: string; load: () => Promise<ChannelFile> }[],
  ): Promise<number> {
    const except = "eta" in from ? undefined : from.channelId;
    // A message of files alone has no words block: each file carries the line that says who wrote it.
    let sent =
      text.trim() === ""
        ? 0
        : await this.#mirror(
            target,
            `${messageId}:text`,
            async (reader, record, session, to) => {
              const parts = this.#split(
                record,
                "",
                `${this.#byline(record, from)}\n${text}`,
              );
              const failure = await this.#enqueue(reader, () =>
                this.#sendParts(reader, session, to, parts),
              );
              return failure === undefined ? "sent" : "none";
            },
            except,
          );
    for (const [index, file] of files.entries())
      sent += await this.#mirrorFile(
        target,
        `${messageId}:file:${index}`,
        file.name,
        file.load,
        "",
        undefined,
        except,
        (record) => `${this.#byline(record, from)}\n`,
      );
    return sent;
  }

  /** The line that says who wrote a message, in the channel's language. */
  #byline(
    record: ChannelRecord,
    from: { eta: true } | { channelId: string; platform: string; name: string },
  ): string {
    if ("eta" in from) return phrase(record.language, "fromEta");
    const platform = this.#adapters.get(from.platform)?.name;
    return phrase(record.language, "fromSender", {
      name: nameOf(from.name),
      platform: platform ?? from.platform,
    });
  }

  async #mirrorFile(
    target: StoredTarget,
    block: string,
    fileName: string,
    load: () => Promise<ChannelFile>,
    caption: string,
    speaker: string | undefined,
    except?: string,
    byline?: (record: ChannelRecord) => string,
  ): Promise<number> {
    return await this.#mirror(
      target,
      block,
      async (reader, record, session, to) => {
        const lead = this.#lead(target, speaker) + (byline?.(record) ?? "");
        const name = nameOf(fileName, MAX_NAME);
        const said = (key: "fileUnsupported" | "fileNotSent") =>
          this.#enqueue(reader, () =>
            this.#sendParts(reader, session, to, [
              lead + phrase(record.language, key, { file: name }),
            ]),
          );
        const send = session.sendFile;
        if (send === undefined) {
          await said("fileUnsupported");
          return "noted";
        }
        let file: ChannelFile;
        try {
          file = await load();
        } catch {
          // Gone from the host: nothing to send, and trying again would not bring it back.
          await said("fileNotSent");
          return "noted";
        }
        const failure = await this.#enqueue(reader, () =>
          this.#deliver(reader, "file", () =>
            send(to, file, (lead + caption).trimEnd()),
          ),
        );
        if (failure === undefined) return "sent";
        await said("fileNotSent");
        return "none";
      },
    );
  }

  async #mirror(
    target: StoredTarget,
    block: string,
    send: (
      reader: Reader,
      record: ChannelRecord,
      session: ChannelSession,
      to: string,
    ) => Promise<"sent" | "noted" | "none">,
    except?: string,
  ): Promise<number> {
    const counts = await Promise.all(
      [...this.#readers.values()].map(async (reader) => {
        let sent = 0;
        if (reader.id === except) return sent;
        const record = this.#store.get(reader.id);
        if (record === undefined || !record.mirror) return sent;
        for (const senderId of record.allowedSenders) {
          const to = { channelId: reader.id, senderId };
          if (this.#told.has(told(block, to))) continue;
          const audience = this.#audience(target, to);
          if (typeof audience === "string") break;
          const outcome = await send(
            audience.reader,
            audience.record,
            audience.session,
            senderId,
          );
          if (outcome !== "none") this.#delivered(block, to);
          if (outcome === "sent") sent += 1;
        }
        return sent;
      }),
    );
    return counts.reduce((sum, count) => sum + count, 0);
  }

  /** `block` has reached this sender: `mirror` leaves it out from now on. The oldest records go first. */
  #delivered(
    block: string | undefined,
    to: { channelId: string; senderId: string },
  ): void {
    if (block === undefined) return;
    this.#told.add(told(block, to));
    if (this.#told.size > MAX_TOLD)
      this.#told.delete(this.#told.values().next().value!);
  }

  /** Who an agent's words or file may go to: the sender's reader, connected, or why there is none. */
  #audience(
    target: StoredTarget,
    to: { channelId: string; senderId: string },
  ):
    | { reader: Reader; record: ChannelRecord; session: ChannelSession }
    | string {
    const reader = this.#readers.get(to.channelId);
    const record = this.#store.get(to.channelId);
    if (reader === undefined || record === undefined || !record.enabled)
      return "the channel is off";
    if (reader.standing === "needs_reauth")
      return "the channel needs its token entered again";
    const session = reader.session;
    if (session === undefined || reader.standing !== "connected")
      return "the channel is not connected right now";
    if (!sameTarget(record.target, target))
      return "the channel no longer writes into this conversation";
    if (!record.allowedSenders.includes(to.senderId))
      return "the sender is no longer on the channel's list";
    return { reader, record, session };
  }

  /** The session a sender can be spoken to through now, or undefined: the conditions of `reply`. */
  #sessionFor(
    target: StoredTarget,
    to: { channelId: string; senderId: string },
  ): ChannelSession | undefined {
    const audience = this.#audience(target, to);
    return typeof audience === "string" ? undefined : audience.session;
  }

  /** What goes in front of an agent's words: its name, in a group of two or more agents. */
  #lead(target: StoredTarget, speaker: string | undefined): string {
    const named =
      speaker !== undefined &&
      target.kind === "group" &&
      this.#options.members(target.id).length >= 2;
    return named ? `${nameOf(speaker)}：\n` : "";
  }

  /** Run `work` after everything queued before it, so what an agent said arrives in the order it said it. */
  #enqueue<T>(reader: Reader, work: () => Promise<T>): Promise<T> {
    const done = reader.outbox.then(work);
    reader.outbox = done.then(() => undefined);
    return done;
  }

  /**
   * Shows "typing" in a sender's direct chat while an agent writes a reply to their message: at
   * once, and every few seconds until the returned function is called (a reply of each agent that
   * is answering counts; the mark goes when the last is over). It is shown under the conditions
   * `reply` sends under, and not at all on a platform that has no such mark. It is sent apart
   * from the replies, and a failure to send it is warned about once and is nothing else: not the
   * channel's `lastError`, and the reply does not wait for it.
   */
  typing(
    target: StoredTarget,
    to: { channelId: string; senderId: string },
  ): () => void {
    if (this.#sessionFor(target, to)?.typing === undefined) return () => {};
    const key = `${to.channelId}\n${to.senderId}`;
    const held = this.#typing.get(key);
    if (held === undefined) {
      this.#typing.set(key, {
        count: 1,
        warned: false,
        timer: setInterval(() => this.#beat(key, target, to), TYPING_BEAT_MS),
      });
      this.#beat(key, target, to);
    } else held.count += 1;
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      this.#untype(key, target, to);
    };
  }

  #beat(
    key: string,
    target: StoredTarget,
    to: { channelId: string; senderId: string },
  ): void {
    const entry = this.#typing.get(key);
    const session = this.#sessionFor(target, to);
    if (entry === undefined || session?.typing === undefined) return;
    this.#unwarned(entry, to.channelId, session.typing(to.senderId));
  }

  #untype(
    key: string,
    target: StoredTarget,
    to: { channelId: string; senderId: string },
  ): void {
    const entry = this.#typing.get(key);
    if (entry === undefined) return;
    entry.count -= 1;
    if (entry.count > 0) return;
    clearInterval(entry.timer);
    this.#typing.delete(key);
    const session = this.#sessionFor(target, to);
    if (session?.stopTyping !== undefined)
      this.#unwarned(entry, to.channelId, session.stopTyping(to.senderId));
  }

  /** What sending "typing" did: a failure is warned about once for the entry, with the token cut out. */
  #unwarned(
    entry: { warned: boolean },
    channelId: string,
    sending: Promise<void>,
  ): void {
    sending.catch((error: unknown) => {
      if (entry.warned || this.#stop.signal.aborted) return;
      entry.warned = true;
      this.#options.warn(
        `[eta] channel ${channelId}: showing "typing" failed: ${scrub(
          error instanceof Error ? error.message : String(error),
          this.#store.token(channelId),
        ).slice(0, MAX_ERROR)}`,
      );
    });
  }

  async #sendParts(
    reader: Reader,
    session: ChannelSession,
    to: string,
    parts: readonly string[],
  ): Promise<string | undefined> {
    return await this.#deliver(reader, "reply", async () => {
      for (const part of parts) {
        if (reader.abort.signal.aborted) return;
        await session.send(to, part);
      }
    });
  }

  /**
   * Run one send. A platform's refusal becomes the reader's `sendError` (the token cut out), is
   * warned about, and is returned; a send that works clears an earlier one. Never throws.
   */
  async #deliver(
    reader: Reader,
    noun: "reply" | "file",
    work: () => Promise<void>,
  ): Promise<string | undefined> {
    let failure: string | undefined;
    try {
      await work();
      if (reader.sendError === null) return undefined;
      reader.sendError = null;
    } catch (error) {
      if (reader.abort.signal.aborted) return "the channel was stopped";
      failure = scrub(
        error instanceof Error ? error.message : String(error),
        this.#store.token(reader.id),
      ).slice(0, MAX_ERROR);
      reader.sendError =
        `${noun === "reply" ? "Reply" : "File"} not sent: ${failure}`.slice(
          0,
          MAX_ERROR,
        );
      this.#options.warn(
        `[eta] channel ${reader.id}: sending a ${noun} failed: ${reader.sendError}`,
      );
    }
    this.#options.changed();
    return failure;
  }

  /** A reply the platform refuses is warned about (the token cut out) and does not stop the reader. */
  async #safely(
    reader: Reader,
    what: string,
    work: () => Promise<unknown>,
  ): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (reader.abort.signal.aborted) return;
      this.#options.warn(
        `[eta] channel ${reader.id}: ${what} failed: ${scrub(
          error instanceof Error ? error.message : String(error),
          this.#store.token(reader.id),
        ).slice(0, MAX_ERROR)}`,
      );
    }
  }

  #fail(reader: Reader, error: unknown, token: string | undefined): void {
    const text = scrub(
      error instanceof Error ? error.message : String(error),
      token,
    ).slice(0, MAX_ERROR);
    const previous = reader.standing;
    reader.error = text;
    if (error instanceof ChannelAuthError) {
      reader.standing = "needs_reauth";
      reader.session = undefined;
    } else if (error instanceof ChannelRateLimitedError) {
      reader.standing = "error";
      reader.retryAt = this.#now() + error.retryAfterMs;
      reader.session = undefined;
    } else {
      reader.standing =
        error instanceof ChannelConflictError
          ? "conflict"
          : error instanceof TargetUnavailableError
            ? "target_unavailable"
            : "error";
      reader.failures += 1;
      reader.retryAt = this.#now() + this.#backoff(reader.failures);
      if (!(error instanceof TargetUnavailableError))
        reader.session = undefined;
    }
    if (reader.standing !== previous)
      this.#options.warn(
        `[eta] channel ${reader.id}: ${reader.standing}: ${text}`,
      );
  }

  #backoff(failures: number): number {
    const base = this.#options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
    const max = this.#options.backoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS;
    return Math.min(base * 2 ** (failures - 1), max);
  }
}

function httpResponse(status: number, bytes: Uint8Array, headers: Headers) {
  return { status, bytes, headers, text: new TextDecoder().decode(bytes) };
}

/**
 * The pictures of a message, fetched. One the platform will not give (or that is too large) is
 * left out and said so in `notes`, in the fixed words the adapter chose; any other failure throws.
 */
async function fetchImages(
  message: ChannelMessage,
): Promise<{ images: ChannelFile[]; notes: string[] }> {
  const images: ChannelFile[] = [];
  const notes: string[] = [];
  for (const image of message.images ?? []) {
    try {
      images.push({
        name: image.name,
        contentType: image.contentType,
        bytes: await image.download(MAX_IMAGE_BYTES),
      });
    } catch (error) {
      if (!(error instanceof ChannelFileUnavailableError)) throw error;
      notes.push(`[${error.message}]`);
    }
  }
  return { images, notes };
}

/** The record that a block of words or a file reached a sender. */
function told(
  block: string,
  to: { channelId: string; senderId: string },
): string {
  return `${block}\n${to.channelId}\n${to.senderId}`;
}

/** Whether two targets name the same conversation. */
function sameTarget(a: StoredTarget, b: StoredTarget): boolean {
  return a.kind === "group"
    ? b.kind === "group" && a.id === b.id
    : b.kind === "captain";
}

/**
 * A text in pieces of at most `max` characters, none cut short: each ends at the last line break
 * in its second half when there is one, and otherwise exactly at `max` (never between the two
 * halves of a character outside the basic plane). A text of nothing but space has no pieces.
 */
function splitText(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const lineBreak = rest.lastIndexOf("\n", max);
    if (lineBreak >= max / 2) {
      parts.push(rest.slice(0, lineBreak));
      rest = rest.slice(lineBreak + 1);
      continue;
    }
    const high = /[\uD800-\uDBFF]/.test(rest[max - 1]!);
    parts.push(rest.slice(0, high ? max - 1 : max));
    rest = rest.slice(high ? max - 1 : max);
  }
  if (rest.trim() !== "") parts.push(rest);
  return parts;
}

/** The token cut out of a text that may repeat it (an error made from a URL, say). */
function scrub(text: string, token: string | undefined): string {
  return token === undefined || token === ""
    ? text
    : text.replaceAll(token, "***");
}

/** A name as one short line with nothing in it that reads as markup or a break. */
function nameOf(raw: string, max = MAX_SENDER_NAME): string {
  const name = raw
    .replaceAll(/[\p{C}\u2028\u2029]/gu, " ")
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, max);
  return name === "" ? "(no name)" : name;
}

/**
 * What the agent reads. The first line is the host's, a Markdown quote: the platform, the channel
 * (the account's name as the user gave it), and who sent it, by the name they chose (quoted, it is
 * theirs to make up) and the platform's id. A platform that gives no name but the id (WeChat) has the
 * id once, with no name before it. An empty line follows, so the header stays apart from the text,
 * which comes after it as the sender wrote it. A line in the text made to look like this header is not the first line, and `data.channel`,
 * which only the host writes, names the channel.
 */
function externalText(
  platform: string,
  channelName: string,
  senderId: string,
  senderName: string,
  text: string,
): string {
  const body = text
    .split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)
    .map((line) => line.replaceAll(/\p{Cc}/gu, " "))
    .join("\n");
  const from =
    senderName === senderId
      ? senderId
      : `${JSON.stringify(nameOf(senderName))} (id ${senderId})`;
  return `> ${platform} · account ${nameOf(channelName, MAX_NAME)} · from ${from}\n\n${body}`;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

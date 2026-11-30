/**
 * Channels: a chat-platform account (a Telegram bot, a WeChat ClawBot) whose direct messages are written into a
 * group, or into Captain's own conversation, where they are read.
 *
 * `channels` is eager and publishes the `list` section. A channel is one platform account, one
 * target (a group, or Captain's conversation), one list of senders it listens to, and an on/off
 * switch. The token is
 * sealed on the host: a view says only whether one is set (`tokenSet`), never what it is.
 *
 * Only people on `allowedSenders` are heard. A message from anybody else is dropped and counted
 * (`droppedCount`); it reaches no conversation. Only direct chats are read: group messages and the
 * bot's own are ignored. A message that is let in is written into the target conversation as a
 * `system` row (never the user's) whose `data.channel` says where it came from
 * (`ChannelMessageMark`). Its text starts with a line the host writes (platform, channel name,
 * sender's name and id) and quotes every line of the sender's words with `> `.
 *
 * Times are epoch milliseconds.
 */
import type { CallFrame } from "@eta/client-wire-proto";

/* ------------------------------------------------------------------ views */

export const CHANNEL_PLATFORMS = ["telegram", "weixin"] as const;
export type ChannelPlatform = (typeof CHANNEL_PLATFORMS)[number];

/**
 * Where a channel stands.
 * - `connecting`: enabled, and has not read from the platform yet.
 * - `connected`: reading.
 * - `needs_reauth`: the platform refused the token (or the host cannot read the saved one). Not
 *   retried: `update` with a new `token` reconnects.
 * - `error`: the last attempt failed (network, the platform's error, a rate limit); `lastError`
 *   says why and `retryAt` when it tries again.
 * - `conflict`: another process reads the same bot (Telegram answers 409); retried, `retryAt`.
 * - `target_unavailable`: the target group is missing or archived, or Captain is off (the target
 *   is Captain's conversation); messages wait on the platform and are retried, `retryAt`.
 * - `disabled`: switched off; nothing is read.
 */
export type ChannelStatus =
  | "connecting"
  | "connected"
  | "needs_reauth"
  | "error"
  | "conflict"
  | "target_unavailable"
  | "disabled";

/** The language of what eta says to a platform on its own: prompts, replies to commands, the command menu. */
export const CHANNEL_LANGUAGES = ["zh", "en"] as const;
export type ChannelLanguage = (typeof CHANNEL_LANGUAGES)[number];

/** What `data.channel` of a message a channel wrote holds. Only the host writes it. */
export interface ChannelMessageMark {
  channelId: string;
  platform: ChannelPlatform;
  /** The platform's id of the sender. */
  senderId: string;
  /** What the sender calls themselves, as the platform reported it. */
  senderName: string;
}

/**
 * Where a channel's messages go. A group is named by its conversation id (`name` is its name now;
 * a group that is gone shows "(deleted)" and the channel is `target_unavailable`). `captain` is
 * Captain's own conversation, whichever it is when a message arrives: it is never stored as an id.
 */
export type ChannelTarget =
  | { kind: "group"; id: string; name: string }
  | { kind: "captain" };

/** What a client sends to choose a target. */
export type ChannelTargetInput =
  | { kind: "group"; id: string }
  | { kind: "captain" };

export interface ChannelView {
  id: string;
  platform: ChannelPlatform;
  name: string;
  target: ChannelTarget;
  /** What eta's own words to this channel's senders are in; the words of people and agents are as written. */
  language: ChannelLanguage;
  /** The platform ids of the senders heard (Telegram: numeric user ids; WeChat: `...@im.wechat`). Never empty while enabled. */
  allowedSenders: string[];
  /** The names the user gave to some of `allowedSenders`, by id. A sender with none is shown by the name the platform gives, else by the id. */
  senderNames: Record<string, string>;
  /** The gateway address the token goes with, for a platform that has one (WeChat); absent for the others. Not a secret. */
  baseUrl?: string;
  /** What is said in the conversation the channel writes into, from the moment this was turned on, also goes to every sender on `allowedSenders`: an agent's words and files, and what Captain posts. What the user writes, and what a channel brought in, does not. */
  mirror: boolean;
  enabled: boolean;
  /** A token is saved. Its value is never in a view. */
  tokenSet: boolean;
  status: ChannelStatus;
  /** When a message was last written into the target conversation; null when none was. */
  lastMessageAt: number | null;
  /** The last failure, with the token removed; null while there is none. */
  lastError: string | null;
  /** When it tries again after `error`, `conflict` or `target_unavailable`; null otherwise. */
  retryAt: number | null;
  /** Messages from senders not on the list, dropped since the channel was made. */
  droppedCount: number;
  createdAt: number;
  updatedAt: number;
}

/* ------------------------------------------------------------------ sections */

export interface ChannelsSections {
  list: ChannelView[];
}

/* ------------------------------------------------------------------ WeChat login */

/** Why a WeChat QR login ended without credentials. */
export type WeixinLoginFailure =
  | "binded"
  | "expired"
  | "blocked"
  | "timeout"
  | "host_rejected"
  | "incomplete"
  | "cancelled"
  | "error";

/**
 * Where a WeChat QR login stands. `qrUrl` is the text of the QR code to draw (a URL, not an image).
 * The credentials come only with `confirmed`, once; a login that ends has no session left.
 */
export interface WeixinLoginView {
  sessionId: string;
  state: "wait" | "scanned" | "verify" | "confirmed" | "failed";
  qrUrl?: string;
  /** The QR code was replaced by a new one for this reason. */
  renewed?: "expired" | "blocked";
  /** A verification code was sent and the gateway did not take it. */
  wrongCode?: boolean;
  botToken?: string;
  baseUrl?: string;
  /** The WeChat id of the person who scanned, to put on the list of senders. */
  userId?: string;
  reason?: WeixinLoginFailure;
  message?: string;
}

/* ------------------------------------------------------------------ actions */

export const CHANNEL_ACTIONS = [
  "add",
  "update",
  "remove",
  "setEnabled",
  "weixinLoginStart",
  "weixinLoginStatus",
  "weixinLoginCancel",
  "senderAvatar",
] as const;
export type ChannelAction = (typeof CHANNEL_ACTIONS)[number];

/** Valid requests from a client. The server still validates untrusted JSON at runtime. */
export interface ChannelArgs {
  /**
   * Off unless `enabled` is true, which needs a non-empty `allowedSenders`. A group `target` must
   * be a group that exists and is not archived. With no `target`, a group is made for the channel
   * (Captain is its only member, named "<platform> · <channel name>") and the channel is bound to
   * it; `{ kind: "captain" }` is only ever what the client asks for.
   */
  add: {
    platform: ChannelPlatform;
    name: string;
    token: string;
    allowedSenders: string[];
    /** Names for some of `allowedSenders`; a key that is not one of them is dropped. */
    senderNames?: Record<string, string>;
    target?: ChannelTargetInput;
    /** Absent is `en`. */
    language?: ChannelLanguage;
    /** WeChat only: the gateway address the token goes with (https, under weixin.qq.com); absent is `https://ilinkai.weixin.qq.com`. */
    baseUrl?: string;
    /** Absent is off. */
    mirror?: boolean;
    enabled?: boolean;
  };
  /**
   * Only what is given changes. A new `token` replaces the saved one, clears `needs_reauth`, and
   * drops what waited on the platform; `allowedSenders` cannot be emptied while enabled. A
   * `target` rebinds the channel (a group, or Captain's conversation); absent leaves it.
   */
  update: {
    channelId: string;
    name?: string;
    token?: string;
    allowedSenders?: string[];
    /** Absent leaves the names; given, it is all of them: one left out loses its name, and an empty string clears one. A sender taken off `allowedSenders` loses its name. */
    senderNames?: Record<string, string>;
    target?: ChannelTargetInput;
    language?: ChannelLanguage;
    /** WeChat only. Another address is another gateway: the read position starts over. */
    baseUrl?: string;
    mirror?: boolean;
  };
  /** Unbinds the channel; the group it wrote into, and Captain's conversation, stay as they are. */
  remove: { channelId: string };
  /** Enabling needs a non-empty `allowedSenders` and drops what waited on the platform meanwhile. */
  setEnabled: { channelId: string; enabled: boolean };
  /** Gets a WeChat bot token and gateway address by scanning a QR code. The login lives in the host's memory only, at most four at once. */
  weixinLoginStart: Record<string, never>;
  /** One request to the gateway for a login (it waits up to 35 s), with the verification number the user entered, if any. */
  weixinLoginStatus: { sessionId: string; verifyCode?: string };
  /** Ends a login: the host asks the gateway nothing more for it. */
  weixinLoginCancel: { sessionId: string };
  /** The picture and the name one of a channel's `allowedSenders` has on the platform. The host asks the platform and keeps the answer for a while; the token and the platform's file address never leave it. */
  senderAvatar: { channelId: string; senderId: string };
}
export interface ChannelResults {
  add: { channel: ChannelView };
  update: { channel: ChannelView };
  remove: { channelId: string };
  setEnabled: { channel: ChannelView };
  weixinLoginStart: WeixinLoginView;
  weixinLoginStatus: WeixinLoginView;
  weixinLoginCancel: Record<string, never>;
  /**
   * A data URL of the picture, and the name the sender goes by (a person's name, else `@username`); each null when there is none
   * (the sender keeps it hidden or never wrote to the bot, the platform has none to give, or the ask failed).
   */
  senderAvatar: { image: string | null; name: string | null };
}
export type ChannelCall = {
  [A in ChannelAction]: Omit<CallFrame, "target" | "action" | "args"> & {
    target: "channels";
    action: A;
    args: ChannelArgs[A];
  };
}[ChannelAction];

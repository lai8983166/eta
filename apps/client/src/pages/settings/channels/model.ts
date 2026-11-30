import type {
  ChannelArgs,
  ChannelLanguage,
  ChannelPlatform,
  ChannelStatus,
  ChannelTarget,
  ChannelTargetInput,
  ChannelView,
  ConversationSummary,
  WeixinLoginFailure,
  WeixinLoginView,
} from "@eta/client-contracts";
import type { uiText } from "../../../i18n";
import { WireError } from "@eta/client-contracts/wire";
import { problemText } from "../../../services/problem-text";

type MessageKey = Parameters<typeof uiText>[0];

/** The platforms a channel can be on, in the order the form offers them. */
export const platforms: ChannelPlatform[] = ["telegram", "weixin"];

/** What each platform is called. */
export const platformLabel = {
  telegram: "channelPlatformTelegram",
  weixin: "channelPlatformWeixin",
} as const satisfies Record<ChannelPlatform, MessageKey>;

/** The words of the form that depend on the platform. */
export const platformText = {
  namePlaceholder: {
    telegram: "channelNamePlaceholder",
    weixin: "channelNamePlaceholderWeixin",
  },
  tokenHint: {
    telegram: "channelTokenHint",
    weixin: "channelTokenHintWeixin",
  },
  sendersHint: {
    telegram: "channelSendersHint",
    weixin: "channelSendersHintWeixin",
  },
  senderPlaceholder: {
    telegram: "channelSenderPlaceholder",
    weixin: "channelSenderPlaceholderWeixin",
  },
} as const satisfies Record<string, Record<ChannelPlatform, MessageKey>>;

/** What the host calls a platform in the name of the group it makes: the same in every language. */
export const groupPrefix = {
  telegram: "Telegram",
  weixin: "WeChat",
} as const satisfies Record<ChannelPlatform, string>;

/** The gateway a WeChat channel starts with: where the QR login hands out tokens. */
export const DEFAULT_WEIXIN_BASE_URL = "https://ilinkai.weixin.qq.com";

/** The label of each status: all seven the host can report. */
export const statusLabel = {
  connecting: "channelStatusConnecting",
  connected: "channelStatusConnected",
  needs_reauth: "channelStatusNeedsReauth",
  error: "channelStatusError",
  conflict: "channelStatusConflict",
  target_unavailable: "channelStatusTargetUnavailable",
  disabled: "channelStatusDisabled",
} as const satisfies Record<ChannelStatus, MessageKey>;

/** What a status asks of the user, for the ones that do. */
const statusHint = {
  needs_reauth: "channelHintNeedsReauth",
  conflict: "channelHintConflict",
  target_unavailable: "channelHintTargetUnavailable",
} as const satisfies Partial<Record<ChannelStatus, MessageKey>>;

export function hintFor(status: ChannelStatus): MessageKey | undefined {
  return status in statusHint
    ? statusHint[status as keyof typeof statusHint]
    : undefined;
}

/** An enabled channel that is not reading and will not mend itself: the summary counts it. */
export function needsAttention(channel: ChannelView): boolean {
  return (
    channel.enabled &&
    (channel.status === "needs_reauth" ||
      channel.status === "error" ||
      channel.status === "conflict" ||
      channel.status === "target_unavailable")
  );
}

/**
 * Why a call failed, in the host's own words: its message is the text (a refused group, an empty
 * list), not translated and not replaced. Only a failure that is not the host's (no connection, a
 * timeout) is said as the app says it.
 */
export function channelProblem(problem: unknown): string {
  return problem instanceof WireError && problem.code === "server"
    ? problem.message
    : problemText(problem);
}

/** The colour of a status's dot: a palette name. */
export function statusTone(
  status: ChannelStatus,
): "green" | "warning" | "red" | "muted" {
  switch (status) {
    case "connected":
      return "green";
    case "conflict":
    case "target_unavailable":
      return "warning";
    case "needs_reauth":
    case "error":
      return "red";
    case "connecting":
    case "disabled":
      return "muted";
  }
}

/** The host's own words are not translated: only a link to the Network settings is added to them. */
export function mentionsPrivateNetwork(error: string | null): boolean {
  return error !== null && /private network/i.test(error);
}

/** The language a new channel starts with: the one the interface is in. */
export function startLanguage(locale: string): ChannelLanguage {
  return locale.startsWith("zh") ? "zh" : "en";
}

/** The label of each language the host can speak to a platform in; each names itself. */
export const languageLabel = {
  zh: "channelLanguageZh",
  en: "channelLanguageEn",
} as const satisfies Record<ChannelLanguage, MessageKey>;

/** Where messages go, as the user chooses it; `new` is only offered when adding. */
export type TargetChoice =
  | { kind: "new" }
  | { kind: "group"; id: string }
  | { kind: "captain" };

/** `new` is no `target` at all: the host makes the group. */
export function targetInput(
  choice: TargetChoice,
): ChannelTargetInput | undefined {
  switch (choice.kind) {
    case "new":
      return undefined;
    case "group":
      return { kind: "group", id: choice.id };
    case "captain":
      return { kind: "captain" };
  }
}

export function choiceOf(target: ChannelTarget): TargetChoice {
  return target.kind === "group"
    ? { kind: "group", id: target.id }
    : { kind: "captain" };
}

function sameTarget(choice: TargetChoice, target: ChannelTarget): boolean {
  return choice.kind === "group"
    ? target.kind === "group" && target.id === choice.id
    : choice.kind === target.kind;
}

/** A group is chosen with its id: a group choice with none says what is missing. */
export function targetProblem(choice: TargetChoice): MessageKey | undefined {
  return choice.kind === "group" && choice.id === ""
    ? "channelTargetGroupMissing"
    : undefined;
}

export interface GroupOption {
  id: string;
  name: string;
}

/**
 * The groups a channel may be bound to: the ones not archived. A channel's own group stays in the
 * list even when it is archived or gone, so the form can say what it is bound to now.
 */
export function groupOptions(
  conversations: readonly ConversationSummary[],
  current?: ChannelTarget,
): GroupOption[] {
  const groups = conversations
    .filter((item) => item.kind === "group" && !item.archived)
    .map((item) => ({ id: item.id, name: item.name }));
  if (
    current?.kind === "group" &&
    !groups.some((item) => item.id === current.id)
  )
    groups.unshift({ id: current.id, name: current.name });
  return groups;
}

/** What a sender id looks like on each platform, and what is said when it does not. */
const senderFormat = {
  telegram: { format: /^\d{1,20}$/, problem: "channelSenderInvalid" },
  weixin: {
    format: /^[\w.=-]+@im\.wechat$/,
    problem: "channelSenderInvalidWeixin",
  },
} as const satisfies Record<
  ChannelPlatform,
  { format: RegExp; problem: MessageKey }
>;

/**
 * A Telegram user id is a number, a WeChat user id ends in `@im.wechat`. Several can be pasted at
 * once, split by commas, spaces or lines; one that is not an id refuses them all, and one already
 * on the list is not added twice.
 */
export function addSenders(
  senders: readonly string[],
  input: string,
  platform: ChannelPlatform = "telegram",
): { senders: string[]; problem?: MessageKey } {
  const ids = input.split(/[\s,;，；]+/).filter((item) => item !== "");
  const { format, problem } = senderFormat[platform];
  if (ids.some((id) => !format.test(id)))
    return { senders: [...senders], problem };
  return { senders: [...new Set([...senders, ...ids])] };
}

/** A channel with nobody on its list cannot be on: the host refuses it, so the form says so first. */
export function canEnable(senders: readonly string[]): boolean {
  return senders.length > 0;
}

/** The names typed for the senders on the list: trimmed, a blank one left out, one for someone no longer on the list dropped. */
function namesOf(
  senders: readonly string[],
  names: Readonly<Record<string, string>>,
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const id of senders) {
    const name = names[id]?.trim();
    if (name) kept[id] = name;
  }
  return kept;
}

function sameNames(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length && keys.every((id) => a[id] === b[id])
  );
}

export interface AddForm {
  /** Absent is Telegram. */
  platform?: ChannelPlatform | undefined;
  /** The gateway address, for WeChat only; empty is the default. */
  baseUrl?: string | undefined;
  name: string;
  token: string;
  senders: readonly string[];
  /** The names typed for some of `senders`, by id. */
  senderNames?: Readonly<Record<string, string>> | undefined;
  target: TargetChoice;
  language: ChannelLanguage;
  /** Absent is off. */
  mirror?: boolean | undefined;
  enabled: boolean;
}

export function addProblem(form: AddForm): MessageKey | undefined {
  return targetProblem(form.target);
}

export function addReady(form: AddForm): boolean {
  return (
    form.name.trim() !== "" &&
    form.token.trim() !== "" &&
    addProblem(form) === undefined &&
    (!form.enabled || canEnable(form.senders))
  );
}

export function addArgs(form: AddForm): ChannelArgs["add"] {
  const target = targetInput(form.target);
  const platform = form.platform ?? "telegram";
  const baseUrl = platform === "weixin" ? form.baseUrl?.trim() : undefined;
  const senderNames = namesOf(form.senders, form.senderNames ?? {});
  return {
    platform,
    name: form.name.trim(),
    token: form.token.trim(),
    allowedSenders: [...form.senders],
    ...(Object.keys(senderNames).length > 0 ? { senderNames } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(target ? { target } : {}),
    language: form.language,
    ...(form.mirror ? { mirror: true } : {}),
    enabled: form.enabled,
  };
}

export interface EditForm {
  name: string;
  /** The gateway address, for WeChat only; empty keeps the saved one. */
  baseUrl?: string | undefined;
  /** Empty keeps the saved token. */
  token: string;
  senders: readonly string[];
  /** The names typed for some of `senders`, by id; absent leaves the saved ones. */
  senderNames?: Readonly<Record<string, string>> | undefined;
  target: TargetChoice;
  language: ChannelLanguage;
  mirror?: boolean | undefined;
}

export function editProblem(
  channel: ChannelView,
  form: EditForm,
): MessageKey | undefined {
  if (channel.enabled && !canEnable(form.senders))
    return "channelSendersEnabledEmpty";
  return targetProblem(form.target);
}

/** Only what differs from the channel; `undefined` when nothing does. A blank token is not sent. */
export function updateArgs(
  channel: ChannelView,
  form: EditForm,
): ChannelArgs["update"] | undefined {
  const name = form.name.trim();
  const token = form.token.trim();
  const target = targetInput(form.target);
  const baseUrl =
    channel.platform === "weixin" ? form.baseUrl?.trim() : undefined;
  const names =
    form.senderNames === undefined
      ? undefined
      : namesOf(form.senders, form.senderNames);
  const saved = namesOf(form.senders, channel.senderNames);
  const args: ChannelArgs["update"] = {
    channelId: channel.id,
    ...(name !== "" && name !== channel.name ? { name } : {}),
    ...(baseUrl && baseUrl !== channel.baseUrl ? { baseUrl } : {}),
    ...(token !== "" ? { token } : {}),
    ...(form.senders.join(",") !== channel.allowedSenders.join(",")
      ? { allowedSenders: [...form.senders] }
      : {}),
    ...(names && !sameNames(names, saved) ? { senderNames: names } : {}),
    ...(target && !sameTarget(form.target, channel.target) ? { target } : {}),
    ...(form.language !== channel.language ? { language: form.language } : {}),
    ...(form.mirror !== undefined && form.mirror !== channel.mirror
      ? { mirror: form.mirror }
      : {}),
  };
  return Object.keys(args).length > 1 ? args : undefined;
}

/** A time of day, with the date when it is not today. */
export function formatTime(at: number, locale: string, now = Date.now()) {
  const date = new Date(at);
  const today = date.toDateString() === new Date(now).toDateString();
  return date.toLocaleString(
    locale,
    today
      ? { hour: "numeric", minute: "2-digit" }
      : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  );
}

/** What the QR login shows while it waits: the states that are not the end. */
export const loginStateLabel = {
  wait: "channelScanWait",
  scanned: "channelScanScanned",
  verify: "channelScanVerify",
} as const satisfies Partial<Record<WeixinLoginView["state"], MessageKey>>;

/** Why a login ended without credentials. `error` and `cancelled` have no fixed words: the host's own, or none. */
export const loginFailureLabel = {
  binded: "channelScanBinded",
  expired: "channelScanExpired",
  blocked: "channelScanBlocked",
  timeout: "channelScanTimeout",
  host_rejected: "channelScanHostRejected",
  incomplete: "channelScanIncomplete",
} as const satisfies Partial<Record<WeixinLoginFailure, MessageKey>>;

/** Why the QR code on screen is a new one. */
export const loginRenewedLabel = {
  expired: "channelScanRenewedExpired",
  blocked: "channelScanRenewedBlocked",
} as const satisfies Record<
  NonNullable<WeixinLoginView["renewed"]>,
  MessageKey
>;

/** A login that has ended, one way or the other: the host has no session for it any more. */
export function loginEnded(view: WeixinLoginView): boolean {
  return view.state === "confirmed" || view.state === "failed";
}

/** The words for why a login ended, when there are fixed ones. */
export function loginFailureKey(
  reason: WeixinLoginFailure | undefined,
): MessageKey | undefined {
  return reason === undefined
    ? undefined
    : (loginFailureLabel as Partial<Record<WeixinLoginFailure, MessageKey>>)[
        reason
      ];
}

/** What a confirmed login hands to the form; absent when it came without a token. */
export function loginCredentials(
  view: WeixinLoginView,
): { token: string; baseUrl: string; userId?: string } | undefined {
  if (view.state !== "confirmed" || !view.botToken || !view.baseUrl)
    return undefined;
  return {
    token: view.botToken,
    baseUrl: view.baseUrl,
    ...(view.userId ? { userId: view.userId } : {}),
  };
}

/** The person who scanned is on the list of senders, once. */
export function withSender(
  senders: readonly string[],
  userId: string | undefined,
): string[] {
  return userId === undefined || senders.includes(userId)
    ? [...senders]
    : [...senders, userId];
}

import type {
  ChannelStatus,
  ChannelView,
  ConversationSummary,
  WeixinLoginFailure,
  WeixinLoginView,
} from "@eta/client-contracts";
import { WireError } from "@eta/client-contracts/wire";
import { expect, test } from "nsh/test";
import { clientMessages } from "../src/i18n/messages";
import {
  addArgs,
  addReady,
  addSenders,
  canEnable,
  channelProblem,
  choiceOf,
  editProblem,
  formatTime,
  groupOptions,
  hintFor,
  languageLabel,
  loginEnded,
  loginFailureLabel,
  loginRenewedLabel,
  loginStateLabel,
  mentionsPrivateNetwork,
  needsAttention,
  platformLabel,
  platforms,
  platformText,
  startLanguage,
  statusLabel,
  statusTone,
  targetInput,
  targetProblem,
  updateArgs,
} from "../src/pages/settings/channels/model";

const statuses: ChannelStatus[] = [
  "connecting",
  "connected",
  "needs_reauth",
  "error",
  "conflict",
  "target_unavailable",
  "disabled",
];

const channel = (patch: Partial<ChannelView> = {}): ChannelView => ({
  id: "c1",
  platform: "telegram",
  name: "Home",
  target: { kind: "group", id: "g1", name: "Telegram · Home" },
  language: "en",
  allowedSenders: ["111"],
  senderNames: {},
  mirror: false,
  enabled: false,
  tokenSet: true,
  status: "disabled",
  lastMessageAt: null,
  lastError: null,
  retryAt: null,
  droppedCount: 0,
  createdAt: 1,
  updatedAt: 1,
  ...patch,
});

const group = (
  id: string,
  name: string,
  patch: Partial<ConversationSummary> = {},
): ConversationSummary =>
  ({
    id,
    name,
    kind: "group",
    archived: false,
    ...patch,
  }) as ConversationSummary;

test("every status has a label in both languages", () => {
  for (const status of statuses) {
    const [en, zh] = clientMessages[statusLabel[status]];
    expect(en).not.toBe("");
    expect(zh).not.toBe("");
  }
  expect(Object.keys(statusLabel).sort()).toEqual([...statuses].sort());
});

test("the statuses that ask something of the user say what, in both languages", () => {
  const hinted = statuses.filter((status) => hintFor(status) !== undefined);
  expect(hinted.sort()).toEqual([
    "conflict",
    "needs_reauth",
    "target_unavailable",
  ]);
  for (const status of hinted) {
    const [en, zh] = clientMessages[hintFor(status)!];
    expect(en).not.toBe("");
    expect(zh).not.toBe("");
  }
  expect(clientMessages[hintFor("needs_reauth")!][1]).toContain("token");
});

test("a channel needs attention when it is on and not reading by itself", () => {
  const on = (status: ChannelStatus) => channel({ enabled: true, status });
  expect(needsAttention(on("connected"))).toBe(false);
  expect(needsAttention(on("connecting"))).toBe(false);
  for (const status of [
    "needs_reauth",
    "error",
    "conflict",
    "target_unavailable",
  ] as const)
    expect(needsAttention(on(status))).toBe(true);
  expect(needsAttention(channel({ enabled: false, status: "disabled" }))).toBe(
    false,
  );
});

test("a host's refusal is shown as it wrote it", () => {
  const refused = new WireError("server", "channels.add: group g1 is archived");
  expect(channelProblem(refused)).toBe("channels.add: group g1 is archived");
  expect(channelProblem(new WireError("disconnected", "closed"))).not.toBe(
    "closed",
  );
  expect(channelProblem(new WireError("timeout", "no reply"))).not.toBe(
    "no reply",
  );
});

test("a status's dot says whether it is reading, waiting for the user, or off", () => {
  expect(statusTone("connected")).toBe("green");
  expect(statusTone("needs_reauth")).toBe("red");
  expect(statusTone("error")).toBe("red");
  expect(statusTone("conflict")).toBe("warning");
  expect(statusTone("target_unavailable")).toBe("warning");
  expect(statusTone("connecting")).toBe("muted");
  expect(statusTone("disabled")).toBe("muted");
});

test("only an error that names a private network gets the link to Network", () => {
  expect(mentionsPrivateNetwork(null)).toBe(false);
  expect(mentionsPrivateNetwork("fetch failed")).toBe(false);
  expect(
    mentionsPrivateNetwork(
      "web_fetch blocked: api.telegram.org resolves to a private network address (198.18.0.5)",
    ),
  ).toBe(true);
  expect(mentionsPrivateNetwork("Private Network address")).toBe(true);
});

test("the new group is the default and sends no target", () => {
  expect(targetInput({ kind: "new" })).toBeUndefined();
  expect(targetInput({ kind: "group", id: "g1" })).toEqual({
    kind: "group",
    id: "g1",
  });
  expect(targetInput({ kind: "captain" })).toEqual({ kind: "captain" });
});

test("a group choice with no group is refused, the others are not", () => {
  expect(targetProblem({ kind: "group", id: "" })).toBe(
    "channelTargetGroupMissing",
  );
  expect(targetProblem({ kind: "group", id: "g1" })).toBeUndefined();
  expect(targetProblem({ kind: "new" })).toBeUndefined();
  expect(targetProblem({ kind: "captain" })).toBeUndefined();
});

test("a channel's target is the choice the editing form starts on", () => {
  expect(choiceOf({ kind: "group", id: "g1", name: "Home" })).toEqual({
    kind: "group",
    id: "g1",
  });
  expect(choiceOf({ kind: "captain" })).toEqual({ kind: "captain" });
});

test("only groups that are not archived can be chosen, and a channel keeps its own", () => {
  const all = [
    group("g1", "Home"),
    group("g2", "Old", { archived: true }),
    { ...group("c", "Captain"), kind: "captain" } as ConversationSummary,
  ];
  expect(groupOptions(all)).toEqual([{ id: "g1", name: "Home" }]);
  expect(groupOptions(all, { kind: "group", id: "g2", name: "Old" })).toEqual([
    { id: "g2", name: "Old" },
    { id: "g1", name: "Home" },
  ]);
  expect(groupOptions(all, { kind: "group", id: "g1", name: "Home" })).toEqual([
    { id: "g1", name: "Home" },
  ]);
});

test("senders are numeric ids, added once, several at a time", () => {
  expect(addSenders([], " 123 ")).toEqual({ senders: ["123"] });
  expect(addSenders(["123"], "123, 456\n789")).toEqual({
    senders: ["123", "456", "789"],
  });
  const refused = addSenders(["123"], "456 @alice");
  expect(refused.senders).toEqual(["123"]);
  expect(refused.problem).toBe("channelSenderInvalid");
  expect(addSenders(["123"], "-5").problem).toBe("channelSenderInvalid");
  expect(addSenders(["123"], "  ")).toEqual({ senders: ["123"] });
});

test("a channel is enabled only with somebody on its list", () => {
  expect(canEnable([])).toBe(false);
  expect(canEnable(["1"])).toBe(true);
});

const form = {
  name: " Home ",
  token: " 123:abc ",
  senders: [] as string[],
  target: { kind: "new" } as const,
  language: "en" as const,
  enabled: false,
};

test("a form needs a name and a token, and enabling needs a sender", () => {
  expect(addReady(form)).toBe(true);
  expect(addReady({ ...form, name: " " })).toBe(false);
  expect(addReady({ ...form, token: "" })).toBe(false);
  expect(addReady({ ...form, enabled: true })).toBe(false);
  expect(addReady({ ...form, enabled: true, senders: ["1"] })).toBe(true);
  expect(addReady({ ...form, target: { kind: "group", id: "" } })).toBe(false);
});

test("adding without a target sends none, and Captain is only sent when chosen", () => {
  const plain = addArgs(form);
  expect(plain).toEqual({
    platform: "telegram",
    name: "Home",
    token: "123:abc",
    allowedSenders: [],
    language: "en",
    enabled: false,
  });
  expect("target" in plain).toBe(false);
  expect(addArgs({ ...form, target: { kind: "captain" } }).target).toEqual({
    kind: "captain",
  });
  expect(
    addArgs({ ...form, target: { kind: "group", id: "g9" } }).target,
  ).toEqual({ kind: "group", id: "g9" });
});

const edit = {
  name: "Home",
  token: "",
  senders: ["111"],
  target: { kind: "group", id: "g1" } as const,
  language: "en" as const,
};

test("an edit that changes nothing sends nothing", () => {
  expect(updateArgs(channel(), edit)).toBeUndefined();
});

test("an empty token is not sent, a typed one is", () => {
  expect(updateArgs(channel(), { ...edit, name: "Work" })).toEqual({
    channelId: "c1",
    name: "Work",
  });
  expect(updateArgs(channel(), { ...edit, token: "  " })).toBeUndefined();
  expect(updateArgs(channel(), { ...edit, token: " 9:new " })).toEqual({
    channelId: "c1",
    token: "9:new",
  });
});

test("an edit sends the senders and the target only when they changed", () => {
  expect(updateArgs(channel(), { ...edit, senders: ["111", "222"] })).toEqual({
    channelId: "c1",
    allowedSenders: ["111", "222"],
  });
  expect(
    updateArgs(channel(), { ...edit, target: { kind: "captain" } }),
  ).toEqual({ channelId: "c1", target: { kind: "captain" } });
  expect(
    updateArgs(channel(), { ...edit, target: { kind: "group", id: "g2" } }),
  ).toEqual({ channelId: "c1", target: { kind: "group", id: "g2" } });
});

test("a new channel starts in the language the interface is in, and a saved one in its own", () => {
  expect(startLanguage("zh-CN")).toBe("zh");
  expect(startLanguage("en-US")).toBe("en");
  expect(startLanguage("fr-FR")).toBe("en");
});

test("adding sends the language chosen, in Chinese as well as English", () => {
  expect(addArgs(form).language).toBe("en");
  expect(addArgs({ ...form, language: "zh" }).language).toBe("zh");
});

test("adding sends mirror only when it is on, and an edit sends it only when it changed", () => {
  expect("mirror" in addArgs(form)).toBe(false);
  expect(addArgs({ ...form, mirror: true }).mirror).toBe(true);
  expect(updateArgs(channel(), { ...edit, mirror: false })).toBeUndefined();
  expect(updateArgs(channel(), edit)).toBeUndefined();
  expect(updateArgs(channel(), { ...edit, mirror: true })).toEqual({
    channelId: "c1",
    mirror: true,
  });
  expect(
    updateArgs(channel({ mirror: true }), { ...edit, mirror: false }),
  ).toEqual({ channelId: "c1", mirror: false });
});

test("an edit sends the language only when it changed", () => {
  expect(
    updateArgs(channel({ language: "zh" }), { ...edit, language: "zh" }),
  ).toBeUndefined();
  expect(updateArgs(channel(), { ...edit, language: "zh" })).toEqual({
    channelId: "c1",
    language: "zh",
  });
  expect(
    updateArgs(channel({ language: "zh" }), { ...edit, language: "en" }),
  ).toEqual({ channelId: "c1", language: "en" });
});

test("each language is offered under its own name in both interface languages", () => {
  for (const key of Object.values(languageLabel))
    expect(clientMessages[key]).toHaveLength(2);
  expect(clientMessages[languageLabel.zh]).toEqual(["中文", "中文"]);
  expect(clientMessages[languageLabel.en]).toEqual(["English", "English"]);
});

test("an enabled channel's list cannot be emptied in the form", () => {
  const on = channel({ enabled: true, status: "connected" });
  expect(editProblem(on, { ...edit, senders: [] })).toBe(
    "channelSendersEnabledEmpty",
  );
  expect(editProblem(on, edit)).toBeUndefined();
  expect(editProblem(channel(), { ...edit, senders: [] })).toBeUndefined();
  expect(
    editProblem(channel(), { ...edit, target: { kind: "group", id: "" } }),
  ).toBe("channelTargetGroupMissing");
});

test("a time is a clock today and a date with a clock another day", () => {
  const now = new Date(2026, 10, 29, 15, 0).getTime();
  const today = formatTime(
    new Date(2026, 10, 29, 9, 5).getTime(),
    "en-US",
    now,
  );
  const before = formatTime(
    new Date(2026, 10, 27, 9, 5).getTime(),
    "en-US",
    now,
  );
  expect(today).toContain("9:05");
  expect(today).not.toContain("Nov");
  expect(before).toContain("Nov");
});

const weixin = (patch: Partial<ChannelView> = {}) =>
  channel({
    platform: "weixin",
    allowedSenders: ["ann@im.wechat"],
    baseUrl: "https://ilinkai.weixin.qq.com",
    ...patch,
  });

test("both platforms are offered, each with words in both languages", () => {
  expect(platforms).toEqual(["telegram", "weixin"]);
  for (const key of [
    ...Object.values(platformLabel),
    ...Object.values(platformText).flatMap((texts) => Object.values(texts)),
  ]) {
    const [en, zh] = clientMessages[key];
    expect(en).not.toBe("");
    expect(zh).not.toBe("");
  }
  expect(clientMessages[platformLabel.weixin]).toEqual(["WeChat", "微信"]);
});

test("a WeChat sender is an id that ends in @im.wechat, and a Telegram one is still a number", () => {
  expect(addSenders([], " ann@im.wechat, bo_1@im.wechat", "weixin")).toEqual({
    senders: ["ann@im.wechat", "bo_1@im.wechat"],
  });
  expect(addSenders(["ann@im.wechat"], "ann@im.wechat", "weixin")).toEqual({
    senders: ["ann@im.wechat"],
  });
  for (const bad of ["123", "ann@example.com", "@im.wechat", "ann@im.wechat.x"])
    expect(addSenders([], bad, "weixin").problem).toBe(
      "channelSenderInvalidWeixin",
    );
  expect(addSenders([], "ann@im.wechat", "telegram").problem).toBe(
    "channelSenderInvalid",
  );
  expect(addSenders([], "123", "weixin").problem).toBe(
    "channelSenderInvalidWeixin",
  );
});

test("adding a WeChat channel sends the platform and the gateway address, and Telegram sends none", () => {
  const added = addArgs({
    ...form,
    platform: "weixin",
    baseUrl: " https://ilinkai.weixin.qq.com ",
  });
  expect(added).toMatchObject({
    platform: "weixin",
    baseUrl: "https://ilinkai.weixin.qq.com",
  });
  expect(
    "baseUrl" in addArgs({ ...form, platform: "weixin", baseUrl: " " }),
  ).toBe(false);
  // An address left in the form after switching back is not sent to Telegram.
  const telegram = addArgs({ ...form, baseUrl: "https://x.weixin.qq.com" });
  expect(telegram.platform).toBe("telegram");
  expect("baseUrl" in telegram).toBe(false);
});

test("an edit of a WeChat channel sends the gateway address only when it differs", () => {
  const saved = weixin();
  const same = { ...edit, senders: ["ann@im.wechat"], baseUrl: saved.baseUrl };
  expect(updateArgs(saved, same)).toBeUndefined();
  expect(updateArgs(saved, { ...same, baseUrl: "" })).toBeUndefined();
  expect(
    updateArgs(saved, { ...same, baseUrl: " https://ilinkbot.weixin.qq.com " }),
  ).toEqual({ channelId: "c1", baseUrl: "https://ilinkbot.weixin.qq.com" });
  // Telegram has no address to change.
  expect(
    updateArgs(channel(), {
      ...edit,
      baseUrl: "https://ilinkbot.weixin.qq.com",
    }),
  ).toBeUndefined();
});

test("names typed for senders are sent when adding, for the senders on the list only, and blank ones are left out", () => {
  const added = addArgs({
    ...form,
    senders: ["111", "222"],
    senderNames: { "111": " Ann ", "222": "  ", "999": "Ghost" },
  });
  expect(added.senderNames).toEqual({ "111": "Ann" });
  expect("senderNames" in addArgs({ ...form, senders: ["111"] })).toBe(false);
});

test("an edit sends the names only when they differ from the saved ones", () => {
  const saved = channel({ senderNames: { "111": "Ann" } });
  const same = { ...edit, senderNames: { "111": "Ann" } };
  expect(updateArgs(saved, same)).toBeUndefined();
  expect(
    updateArgs(saved, { ...same, senderNames: { "111": " Ann " } }),
  ).toBeUndefined();
  expect(
    updateArgs(saved, { ...edit, senderNames: undefined }),
  ).toBeUndefined();
  expect(
    updateArgs(saved, { ...same, senderNames: { "111": "Anna" } }),
  ).toEqual({
    channelId: "c1",
    senderNames: { "111": "Anna" },
  });
  // Clearing the box sends the names that are left: none.
  expect(updateArgs(saved, { ...same, senderNames: { "111": "" } })).toEqual({
    channelId: "c1",
    senderNames: {},
  });
  // A sender taken off the list takes its name along, which the host does itself.
  expect(
    updateArgs(saved, { ...same, senders: [], senderNames: { "111": "Ann" } }),
  ).toEqual({ channelId: "c1", allowedSenders: [] });
});

test("every state a QR login waits in, and every way it fails, has words in both languages", () => {
  const waiting: WeixinLoginView["state"][] = ["wait", "scanned", "verify"];
  expect(Object.keys(loginStateLabel).sort()).toEqual([...waiting].sort());
  const failures: WeixinLoginFailure[] = [
    "binded",
    "expired",
    "blocked",
    "timeout",
    "host_rejected",
    "incomplete",
  ];
  expect(Object.keys(loginFailureLabel).sort()).toEqual([...failures].sort());
  for (const key of [
    ...Object.values(loginStateLabel),
    ...Object.values(loginFailureLabel),
    ...Object.values(loginRenewedLabel),
  ]) {
    const [en, zh] = clientMessages[key];
    expect(en).not.toBe("");
    expect(zh).not.toBe("");
  }
  expect(clientMessages[loginFailureLabel.binded][1]).toContain("token");
});

test("a login is over once it is confirmed or failed", () => {
  const view = (state: WeixinLoginView["state"]): WeixinLoginView => ({
    sessionId: "s",
    state,
  });
  expect(loginEnded(view("confirmed"))).toBe(true);
  expect(loginEnded(view("failed"))).toBe(true);
  for (const state of ["wait", "scanned", "verify"] as const)
    expect(loginEnded(view(state))).toBe(false);
});

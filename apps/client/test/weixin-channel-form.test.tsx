import type { App } from "nsh/test";
import { expect, open, test } from "nsh/test";

// Adding a WeChat channel as a person goes through it: pick the platform, scan, enter the code
// WeChat asks for, and the form is filled in. The host is scripted (see
// fixtures/weixin-channel-form.tsx); its channels calls are listed on the page.

const fixture = "./fixtures/weixin-channel-form.tsx";
const SIZE = { width: 900, height: 900, locale: "en-US" } as const;

async function choose(app: App, platform: string) {
  await app.press("label:Platform");
  await app.waitFor(`label:${platform}`);
  await app.press(`label:${platform}`);
}

async function chooseLanguage(app: App, language: string) {
  await app.press("label:Language");
  await app.waitFor(`label:${language}`);
  await app.press(`label:${language}`);
}

async function chooseTarget(app: App, target: string) {
  await app.press("label:Target");
  await app.waitFor(`label:${target}`);
  await app.press(`label:${target}`);
}

async function form(scenario = "happy") {
  return await open(fixture, {
    ...SIZE,
    urlScheme: `eta://fixture/${scenario}`,
  });
}

const calls = (app: App) =>
  app.texts().filter((text) => /^channels\.\w+/.test(text));
const called = (app: App, action: string) =>
  calls(app).filter((call) => call.startsWith(`channels.${action}`));

test("Telegram is the platform at first, with no scan and no gateway address", async () => {
  const app = await form();
  expect(app.shows("text:Telegram")).toBe(true);
  expect(app.shows("text:WeChat")).toBe(false);
  expect(app.shows("label:Scan to connect")).toBe(false);
  expect(app.shows("label:Gateway address")).toBe(false);
});

test("choosing WeChat offers the scan and the gateway address, and going back takes them away", async () => {
  const app = await form();
  await choose(app, "WeChat");
  expect(app.shows("label:Scan to connect")).toBe(true);
  expect(app.shows("label:Gateway address")).toBe(true);
  expect(app.shows("label:WeChat user id, for example abc123@im.wechat")).toBe(
    false,
  );
  await choose(app, "Telegram");
  expect(app.shows("label:Scan to connect")).toBe(false);
  expect(app.shows("label:Gateway address")).toBe(false);
});

test("a WeChat sender that is not an id ending in @im.wechat is refused", async () => {
  const app = await form();
  await choose(app, "WeChat");
  await app.type("label:Allowed senders", "12345");
  await app.press("label:Add");
  expect(app.shows("A WeChat user id ends in @im.wechat.")).toBe(true);
});

test("scanning shows the QR code, then the scan, the code, and fills the form in", async () => {
  const app = await form();
  await choose(app, "WeChat");
  await app.press("label:Scan to connect");
  await app.waitFor("label:WeChat login QR code");
  await app.waitFor("text:Scanned. Confirm on your phone.");
  await app.waitFor("label:Verification code");
  await app.type("label:Verification code", "000000");
  await app.press("label:Submit code");
  await app.waitFor("text:That code was not accepted. Try again.");
  await app.type("label:Verification code", "123456");
  await app.press("label:Submit code");
  await app.waitFor(
    "text:Connected. The token and gateway address are filled in below.",
  );
  expect(app.shows("label:WeChat login QR code")).toBe(false);
  expect(app.value("label:Gateway address")).toBe(
    "https://ilinkbot.weixin.qq.com",
  );
  expect(app.shows("ann@im.wechat")).toBe(true);
  const sent = called(app, "weixinLoginStatus").filter((call) =>
    call.includes("verifyCode"),
  );
  expect(sent.length).toBe(2);
  expect(app.value("label:Bot token")).toBe("bot-secret-token");
  // The token is in the field only: the host's calls on the page never carry it.
  expect(calls(app).some((call) => call.includes("bot-secret-token"))).toBe(
    false,
  );
});

test("an account that is bound already says so and offers to try again", async () => {
  const app = await form("binded");
  await choose(app, "WeChat");
  await app.press("label:Scan to connect");
  await app.waitFor(
    "text:This WeChat account is already bound, so no new token was issued. If you still have the earlier token, paste it below.",
  );
  expect(app.shows("label:Try again")).toBe(true);
  expect(app.shows("label:WeChat login QR code")).toBe(false);
});

test("cancelling the scan tells the host and takes the code away", async () => {
  const app = await form("hold");
  await choose(app, "WeChat");
  await app.press("label:Scan to connect");
  await app.waitFor("label:WeChat login QR code");
  await app.press("label:Cancel scan");
  await app.waitUntil(() => called(app, "weixinLoginCancel").length === 1);
  expect(app.shows("label:WeChat login QR code")).toBe(false);
  expect(app.shows("label:Scan to connect")).toBe(true);
  expect(called(app, "weixinLoginCancel")[0]).toContain("s1");
});

test("going back to Telegram empties the token and the gateway address", async () => {
  const app = await form();
  await choose(app, "WeChat");
  await app.type("label:Bot token", "wx-token");
  await app.type("label:Gateway address", "https://ilinkbot.weixin.qq.com");
  await choose(app, "Telegram");
  expect(app.value("label:Bot token")).toBe("");
  await choose(app, "WeChat");
  expect(app.value("label:Bot token")).toBe("");
  expect(app.value("label:Gateway address")).toBe("");
});

test("the language is the interface's at first, and the one chosen is what is added", async () => {
  const app = await form();
  expect(app.shows("text:English")).toBe(true);
  await app.type("label:Name", "Ops");
  await app.type("label:Bot token", "tg-token");
  await app.press("label:Add channel");
  await app.waitUntil(() => called(app, "add").length === 1);
  expect(called(app, "add")[0]).toContain('"language":"en"');
});

test("sending the conversation to the senders is off at first, and is added only when it is turned on", async () => {
  const mirror = "label:Send this conversation to the allowed senders";
  const app = await form();
  expect(app.shows(mirror)).toBe(true);
  await app.type("label:Name", "Ops");
  await app.type("label:Bot token", "tg-token");
  await app.press("label:Add channel");
  await app.waitUntil(() => called(app, "add").length === 1);
  expect(called(app, "add")[0]).not.toContain("mirror");

  const second = await form();
  await second.press(mirror);
  await second.type("label:Name", "Ops");
  await second.type("label:Bot token", "tg-token");
  await second.press("label:Add channel");
  await second.waitUntil(() => called(second, "add").length === 1);
  expect(called(second, "add")[0]).toContain('"mirror":true');
});

test("choosing the other language from the menu is what is added", async () => {
  const app = await form();
  await chooseLanguage(app, "中文");
  expect(app.shows("text:中文")).toBe(true);
  await app.type("label:Name", "Ops");
  await app.type("label:Bot token", "tg-token");
  await app.press("label:Add channel");
  await app.waitUntil(() => called(app, "add").length === 1);
  expect(called(app, "add")[0]).toContain('"language":"zh"');
});

test("a saved channel shows its own language and keeps its platform fixed", async () => {
  const app = await form("edit");
  expect(app.shows("text:中文")).toBe(true);
  expect(app.shows("text:Telegram")).toBe(true);
  expect(app.shows("label:Platform")).toBe(false);
  await chooseLanguage(app, "English");
  expect(app.shows("text:English")).toBe(true);
});

test("a new channel offers all three targets and starts on Captain's conversation", async () => {
  const app = await form();
  expect(app.shows("text:Captain's conversation")).toBe(true);
  expect(app.shows("text:Create a new group")).toBe(false);
  expect(app.shows("label:Target")).toBe(true);
  await app.press("label:Target");
  await app.waitFor("label:An existing group");
  expect(app.shows("label:Create a new group")).toBe(true);
  expect(app.shows("label:Captain's conversation")).toBe(true);
  expect(app.shows("label:Choose a group")).toBe(false);
});

test("choosing an existing group brings its menu, and the group chosen is the target added", async () => {
  const app = await form();
  await chooseTarget(app, "An existing group");
  await app.waitFor("label:Choose a group");
  await app.press("label:Choose a group");
  await app.waitFor("label:Launch");
  await app.press("label:Launch");
  expect(app.shows("text:Launch")).toBe(true);
  await app.type("label:Name", "Ops");
  await app.type("label:Bot token", "tg-token");
  await app.press("label:Add channel");
  await app.waitUntil(() => called(app, "add").length === 1);
  expect(called(app, "add")[0]).toContain(
    '"target":{"kind":"group","id":"g1"}',
  );
});

test("a new channel starts with Captain's warning shown, and choosing a new group takes it away", async () => {
  const app = await form();
  const warning =
    "text:External messages will appear in your own conversation with Captain";
  expect(app.shows(warning)).toBe(true);
  await chooseTarget(app, "Create a new group");
  expect(app.shows(warning)).toBe(false);
  await chooseTarget(app, "Captain's conversation");
  expect(app.shows(warning)).toBe(true);
});

test("adding a channel without touching the target writes into Captain's conversation, with no problem shown", async () => {
  const app = await form();
  await app.type("label:Name", "Ops");
  await app.type("label:Bot token", "tg-token");
  await app.press("label:Add channel");
  await app.waitUntil(() => called(app, "add").length === 1);
  expect(called(app, "add")[0]).toContain('"target":{"kind":"captain"}');
});

test("choosing a new group by hand adds the channel with no target, as before", async () => {
  const app = await form();
  await chooseTarget(app, "Create a new group");
  await app.type("label:Name", "Ops");
  await app.type("label:Bot token", "tg-token");
  await app.press("label:Add channel");
  await app.waitUntil(() => called(app, "add").length === 1);
  expect(called(app, "add")[0]).not.toContain('"target"');
});

test("each sender on a saved channel has a name box with the name the user gave in it, and saving a new one sends the names", async () => {
  const app = await form("edit");
  expect(app.shows("label:Name for 42")).toBe(true);
  await app.type("label:Name for 42", "Zed");
  await app.press("label:Save");
  await app.waitUntil(() => called(app, "update").length === 1);
  expect(called(app, "update")[0]).toMatch(
    /"senderNames":\{"42":"[^"]*Zed[^"]*"\}/,
  );
});

test("saving a saved channel without touching the names sends none", async () => {
  const app = await form("edit");
  await chooseLanguage(app, "English");
  await app.press("label:Save");
  await app.waitUntil(() => called(app, "update").length === 1);
  expect(called(app, "update")[0]).not.toContain("senderNames");
});

test("a sender added to a new channel gets a name box, and the name typed is what is added", async () => {
  const app = await form();
  await app.type("label:Allowed senders", "42");
  await app.press("label:Add");
  await app.waitFor("label:Name for 42");
  await app.type("label:Name for 42", "Ann");
  await app.type("label:Name", "Ops");
  await app.type("label:Bot token", "tg-token");
  await app.press("label:Add channel");
  await app.waitUntil(() => called(app, "add").length === 1);
  expect(called(app, "add")[0]).toContain('"senderNames":{"42":"Ann"}');
});

test("a saved channel's target menu has no new group in it", async () => {
  const app = await form("edit");
  expect(app.shows("text:Captain's conversation")).toBe(true);
  await app.press("label:Target");
  await app.waitFor("label:An existing group");
  expect(app.shows("label:Create a new group")).toBe(false);
  expect(app.shows("label:Captain's conversation")).toBe(true);
});

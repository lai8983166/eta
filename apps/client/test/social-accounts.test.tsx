import type { App } from "nsh/test";
import { expect, open, test } from "nsh/test";

// The accounts of chat platforms that write into a group, in its member list: one row for each
// sender on the list of each channel bound to it. The host is scripted (see
// fixtures/social-accounts.tsx).

const fixture = "./fixtures/social-accounts.tsx";

async function list(scenario = "bound") {
  return await open(fixture, {
    width: 400,
    height: 700,
    locale: "en-US",
    urlScheme: `eta://fixture/${scenario}`,
  });
}

const asked = (app: App) =>
  app.texts().filter((text) => text.startsWith("channels.senderAvatar"));

test("a group with channels lists each sender after the agents, and the member count stays the agents'", async () => {
  const app = await list();
  expect(app.shows("text:Social accounts")).toBe(true);
  expect(app.shows("id:social-account:42")).toBe(true);
  expect(app.shows("id:social-account:43")).toBe(true);
  expect(app.shows("id:social-account:ann@im.wechat")).toBe(true);
  expect(app.shows("id:social-account:99")).toBe(false);
  expect(app.shows("text:1 member")).toBe(true);
  expect(app.shows("text:Ada")).toBe(true);
});

test("a group with no channel has no accounts section", async () => {
  const app = await list("none");
  expect(app.shows("text:Social accounts")).toBe(false);
  expect(app.count("id:social-face:logo")).toBe(0);
  expect(app.shows("id:social-account:99")).toBe(false);
  expect(asked(app)).toEqual([]);
});

test("a sender shows the name the platform gives, else the name they gave in a message, else the id", async () => {
  const app = await list();
  await app.waitUntil(() => app.shows("id:social-account:43 >> text:Bo"));
  // The platform's name wins over the one in the message ("Ann Lee").
  expect(app.shows("id:social-account:42 >> text:Ann Platform")).toBe(true);
  expect(app.shows("id:social-account:42 >> text:Ann Lee")).toBe(false);
  // With no name at all, the platform's name and "account" stand in: the id is not shown.
  expect(app.shows("id:social-account:44 >> text:Telegram account")).toBe(true);
  expect(app.shows("id:social-account:44 >> text:44")).toBe(false);
  expect(
    app.shows("id:social-account:ann@im.wechat >> text:WeChat account"),
  ).toBe(true);
  expect(
    app.shows("id:social-account:ann@im.wechat >> text:ann@im.wechat"),
  ).toBe(false);
});

test("the name the user gave comes before the one the platform gives", async () => {
  const app = await list("named");
  await app.waitUntil(() => asked(app).length === 3);
  expect(app.shows("id:social-account:43 >> text:Bo Pinned")).toBe(true);
  expect(app.shows("id:social-account:43 >> text:Bo")).toBe(false);
  // The others keep the name the platform gives.
  expect(app.shows("id:social-account:42 >> text:Ann Platform")).toBe(true);
});

test("a Telegram sender with a picture shows it, the others show their platform's logo", async () => {
  const app = await list();
  await app.waitUntil(() => app.count("id:social-face:photo") === 1);
  expect(app.shows("id:social-account:42 >> id:social-face:photo")).toBe(true);
  expect(app.shows("id:social-account:43 >> id:social-face:logo")).toBe(true);
  expect(
    app.shows("id:social-account:ann@im.wechat >> id:social-face:logo"),
  ).toBe(true);
  expect(app.count("id:social-face:logo")).toBe(3);
});

test("the host is asked for Telegram senders' pictures by channel and sender id, and for no WeChat one", async () => {
  const app = await list();
  await app.waitUntil(() => asked(app).length === 3);
  expect(asked(app).sort()).toEqual([
    'channels.senderAvatar {"channelId":"c1","senderId":"42"}',
    'channels.senderAvatar {"channelId":"c1","senderId":"43"}',
    'channels.senderAvatar {"channelId":"c1","senderId":"44"}',
  ]);
});

test("when the host cannot get a picture the logo stays, and the name falls back to the one in a message", async () => {
  const app = await list("fail");
  await app.waitUntil(() => asked(app).length === 3);
  expect(app.count("id:social-face:photo")).toBe(0);
  expect(app.count("id:social-face:logo")).toBe(4);
  expect(app.shows("id:social-account:42 >> text:Ann Lee")).toBe(true);
});

test("Captain's page lists the accounts of the channels bound to Captain, and none of the groups'", async () => {
  const app = await list("captain");
  expect(app.shows("text:Social accounts")).toBe(true);
  expect(app.shows("id:social-account:51")).toBe(true);
  expect(app.shows("id:social-account:52")).toBe(true);
  expect(app.shows("id:social-account:42")).toBe(false);
  expect(app.shows("id:social-account:ann@im.wechat")).toBe(false);
  expect(app.shows("id:social-account:99")).toBe(false);
  // Only the two Captain accounts are rows.
  expect(app.count("id:social-face:logo")).toBe(2);
  // The member count is still the agents'.
  expect(app.shows("text:1 member")).toBe(true);
});

test("a Captain account is named from the message in Captain's conversation, else by its id", async () => {
  const app = await list("captain");
  await app.waitUntil(() => asked(app).length === 2);
  expect(app.shows("id:social-account:51 >> text:Cy Lee")).toBe(true);
  expect(app.shows("id:social-account:52 >> text:Telegram account")).toBe(true);
  expect(app.shows("id:social-account:52 >> text:52")).toBe(false);
  // Pictures are asked for by the Captain channel's id, for Telegram senders only.
  expect(asked(app).sort()).toEqual([
    'channels.senderAvatar {"channelId":"c3","senderId":"51"}',
    'channels.senderAvatar {"channelId":"c3","senderId":"52"}',
  ]);
});

test("a group's page does not list the accounts of a channel bound to Captain", async () => {
  const app = await list("group-with-captain");
  expect(app.shows("id:social-account:42")).toBe(true);
  expect(app.shows("id:social-account:ann@im.wechat")).toBe(true);
  expect(app.shows("id:social-account:51")).toBe(false);
  expect(app.shows("id:social-account:52")).toBe(false);
  expect(app.shows("id:social-account:99")).toBe(false);
});

test("Captain's page has no accounts section when only groups have channels", async () => {
  const app = await list("captain-none");
  expect(app.shows("text:Social accounts")).toBe(false);
  expect(app.count("id:social-face:logo")).toBe(0);
  expect(app.shows("id:social-account:42")).toBe(false);
  expect(asked(app)).toEqual([]);
});

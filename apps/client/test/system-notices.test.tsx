import { expect, open, test } from "nsh/test";

// A group's system rows say what happened in the reader's language, naming agents as they are
// called now; an event the client does not know keeps the host's words; Captain's proposal stays a
// card. How a notice looks is shown in the PR with a real browser.

const fixture = "./fixtures/system-notices.tsx";

const english = [
  "Ada is now the steward.",
  "Bob is now the steward, taking over from Ada.",
  "Bob left the group; it has no steward now.",
  "Cy is no longer the steward.",
  "This message has used its 5 wake-ups; later @mentions stay in the conversation and wake nobody until you write again.",
  "Created by Captain",
  "Routine “Weekly digest” sent a report: Five launches",
];

const chinese = [
  "Ada 成为主理人。",
  "Bob 成为主理人，接替 Ada。",
  "Bob 退出了群，现在没有主理人。",
  "Cy 不再是主理人。",
  "这条消息已经用完 5 次唤醒；之后的 @ 只记入对话，等你再发言才会唤醒。",
  "由 Captain 创建",
  "定时任务「Weekly digest」发来汇报：Five launches",
];

const unknown = "The launch checklist was archived by the host.";

for (const [locale, lines] of [
  ["en-US", english],
  ["zh-CN", chinese],
] as const)
  test(`each event reads in the reader's language (${locale})`, async () => {
    const app = await open(fixture, { width: 1440, height: 1400, locale });
    for (const line of lines) expect(app.shows(`text:${line}`)).toBe(true);
    expect(app.shows(`text:${unknown}`)).toBe(true);
    // The host's English for a known event is not what the reader sees.
    expect(app.shows("text:Created by Captain.")).toBe(false);
  });

test("a renamed agent's notices use its new name", async () => {
  const app = await open(fixture, {
    width: 1440,
    height: 1400,
    locale: "en-US",
  });
  await app.press("Rename Bob");
  expect(app.shows("text:Bea is now the steward, taking over from Ada.")).toBe(
    true,
  );
  expect(app.shows("text:Bea left the group; it has no steward now.")).toBe(
    true,
  );
});

test("a channel's message shows its source line apart from the text, line breaks kept", async () => {
  const app = await open(fixture, {
    width: 1440,
    height: 1400,
    locale: "en-US",
  });
  expect(app.shows('text:telegram · account Home bot · from "Ada L"')).toBe(
    true,
  );
  expect(app.shows("text:first line\nsecond line")).toBe(true);
  // The quote mark of the header is not shown.
  expect(app.shows('text:> telegram · account Home bot · from "Ada L"')).toBe(
    false,
  );
});

test("a channel message shows its sender's picture before the source line, one ask for each sender", async () => {
  const app = await open(fixture, {
    width: 1440,
    height: 1400,
    locale: "en-US",
  });
  const asked = () =>
    app.texts().filter((text) => text.startsWith("channels.senderAvatar"));
  // Three Telegram messages from sender 42 (one written with kind `system`) and a WeChat one: the host is asked about 42 once.
  await app.waitUntil(() => app.count("id:social-face:photo") === 3);
  expect(asked()).toEqual([
    'channels.senderAvatar {"channelId":"channel-1","senderId":"42"}',
  ]);
  // WeChat gives no picture, so it is its logo (two rows), and it is not asked for.
  expect(app.count("id:social-face:logo")).toBe(2);
});

test("a channel's message is drawn the same whether its kind is message or system", async () => {
  const app = await open(fixture, {
    width: 1440,
    height: 1400,
    locale: "en-US",
  });
  expect(app.shows("text:third line (id 42)")).toBe(true);
  expect(app.shows("text:written as a system row")).toBe(true);
  expect(app.count("id:channel-message")).toBe(5);
  // Neither shows the quote mark of the host's header.
  expect(app.shows("text:> telegram")).toBe(false);
});

test("a channel message has a name row, a marker row with the rule, and a body with none", async () => {
  const app = await open(fixture, {
    width: 1440,
    height: 1400,
    locale: "en-US",
  });
  // Five rows (three Telegram from "Ada L", two WeChat that gave only an id): each has its own name
  // row. A WeChat sender with no name is the platform and "account", not the id.
  expect(app.count("id:channel-message-sender")).toBe(5);
  expect(app.count("text:Ada L")).toBe(3);
  expect(app.count("text:WeChat account")).toBe(2);
  expect(app.shows("text:ann@im.wechat")).toBe(false);
  // The marker row keeps its text, and is another element than the name row.
  expect(app.count("id:channel-message-marker")).toBe(5);
  expect(app.shows('text:telegram · account Home bot · from "Ada L"')).toBe(
    true,
  );
  expect(app.shows("text:weixin")).toBe(true);
  // The test tool reads no border, so the rule is read from where the boxes sit. The marker row's
  // text is indented from its own box by the rule and its padding (14); the name row and the body
  // start where the content box starts, so neither the content box nor the row holding the whole
  // message has a rule or an indent of its own.
  const box = (id: string) => app.layout(`id:${id} >> nth=0`)!;
  const content = box("channel-message-content");
  const marker = box("channel-message-marker");
  const markerText = app.layout(
    'text:telegram · account Home bot · from "Ada L" >> nth=0',
  )!;
  expect(marker.x).toBe(content.x);
  expect(markerText.x - marker.x).toBeGreaterThan(0);
  expect(box("channel-message-sender").x).toBe(content.x);
  expect(app.layout("text:first line\nsecond line")!.x).toBe(content.x);
  // The name row, the marker row and the body are three rows, one below the other.
  expect(box("channel-message-sender").y).toBeLessThan(marker.y);
  expect(markerText.y).toBeGreaterThanOrEqual(marker.y);
  expect(app.layout("text:first line\nsecond line")!.y).toBeGreaterThan(
    marker.y,
  );
});

test("a channel message is not padded at the sides on a phone nor where the layout is compact", async () => {
  const left = async (width: number) => {
    const app = await open(fixture, { width, height: 1400, locale: "en-US" });
    return app.layout("id:channel-message-content >> nth=0")!.x;
  };
  // A phone's width (400) and a compact one (800) start the message at the same place: an agent's
  // reply is not padded in either, so the two are in line.
  expect(await left(800)).toBe(await left(400));
});

test("a message with no header of the host's shows the platform alone when the platform gave only the id", async () => {
  const app = await open(fixture, {
    width: 1440,
    height: 1400,
    locale: "en-US",
  });
  expect(app.shows("text:weixin")).toBe(true);
  expect(app.shows("text:weixin · ann@im.wechat")).toBe(false);
  expect(app.shows("text:no header here")).toBe(true);
});

test("a channel message's source line does not show the sender's id, and the body is left as written", async () => {
  const app = await open(fixture, {
    width: 1440,
    height: 1400,
    locale: "en-US",
  });
  // A Telegram header loses its "(id 42)", a WeChat header its "from <id>".
  expect(
    app.shows('text:telegram · account Home bot · from "Ada L" (id 42)'),
  ).toBe(false);
  expect(app.shows("text:weixin · account Home WeChat")).toBe(true);
  expect(
    app.shows("text:weixin · account Home WeChat · from ann@im.wechat"),
  ).toBe(false);
  // The same digits in a body are the sender's words, not the header's.
  expect(app.shows("text:third line (id 42)")).toBe(true);
});

test("Captain's proposal stays a card, not a notice", async () => {
  const app = await open(fixture, {
    width: 1440,
    height: 1400,
    locale: "en-US",
  });
  expect(app.shows("text:Docs revamp")).toBe(true);
  expect(app.shows("text:Create")).toBe(true);
  expect(app.shows("text:Reject")).toBe(true);
  expect(
    app.shows(
      'text:Captain proposed the group "Docs revamp". It is made when the user confirms it.',
    ),
  ).toBe(false);
});

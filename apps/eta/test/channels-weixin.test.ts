/**
 * The WeChat (ClawBot / iLink) channel. Everything runs against a fake gateway (a `fetch` that answers
 * `getupdates` and `sendmessage` the way the official client's source says the real one does), so no real
 * WeChat token has been used.
 *
 * - Adding: the gateway address is checked (https, under weixin.qq.com, no credentials) because the token goes
 *   there; the token is in no view and not in the clear in the database.
 * - Reading: the first connect drops the backlog; text and transcribed voice are written, everything else
 *   (other items, bot messages, groups, senders off the list) is not; the read position survives a restart;
 *   `ret` or `errcode` not 0 is an error, `-14` in either stops the reader until the token is replaced, and
 *   a long poll that gets no answer in time is not a failure.
 * - Answering back: a reply carries the sender's latest `context_token`; with none it is the channel's
 *   `lastError` and nothing is sent; a long text goes out in order in pieces of at most 4000 characters.
 * - Typing: while an agent writes the reply to a message, the sender's chat shows "typing" (`sendtyping` with
 *   the `typing_ticket` `getconfig` gave for that sender), again every 4 seconds, and the mark is taken away when
 *   the turn ends however it ends; no ticket, no mark; a failure to show it is a warning and nothing else.
 * - Talking back: `/help`, `/pending` and `/to_<name>` work as typed commands; a draft is words with the code
 *   that names it, and a question is words pointing at eta.
 * - Answering a question: `/answer [code] <answer>` answers it the way the app does, for the question the code names
 *   and no other; with no code, the one question that waits; several are listed and left alone.
 * - Mirroring: with a channel's mirror on, what the user sends in eta and what a sender writes in another channel
 *   of the same conversation reach a WeChat sender under a line that says who wrote it, and what a WeChat sender
 *   writes reaches the other channel's senders and not the WeChat sender's own channel (Telegram is a small fake
 *   of the Bot API here, so no real bot or WeChat account has been used).
 * - Deciding a draft: `/accept <code>` and `/discard <code>` do what the buttons do elsewhere, for the draft the
 *   code names and no other; with no code, the one draft that waits; several are listed and left alone; a code that
 *   names nothing says so; a sender who is not listed changes nothing.
 */
import type {
  ChannelArgs,
  ChannelResults,
  ChannelView,
  InteractionView,
  MessageView,
} from "@eta/client-contracts";
import type { ChannelFetch } from "../src/channels/service";
import type { ChannelsTuning } from "../src/product";
import { Buffer } from "node:buffer";
import { createDecipheriv, createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createDecisions } from "../src/channels/decisions";
import { createWeixinAdapter } from "../src/channels/weixin";
import { until } from "./support/client";
import { tempDir } from "./support/host";
import { call, gate, HANG, say, scriptedModels } from "./support/models";
import { world } from "./support/world";

const TOKEN = "wx-bot-token-SECRET-0123456789abcdef";
const BASE = "https://ilinkbot.weixin.qq.com";
const DEFAULT_BASE = "https://ilinkai.weixin.qq.com";
const ANN = "ann@im.wechat";
const BO = "bo@im.wechat";

interface WxItem {
  type?: number;
  text_item?: { text?: string };
  voice_item?: { text?: string };
}

interface WxMessage {
  message_id?: number;
  seq?: number;
  from_user_id?: string;
  group_id?: string;
  message_type?: number;
  item_list?: WxItem[];
  context_token?: string;
}

interface Call {
  endpoint: string;
  url: string;
  headers: Record<string, string>;
  body: Record<string, any>;
  /** The body of a request that carries bytes (the CDN upload). */
  raw: Uint8Array | undefined;
}

/** Where the gateway says to upload, and what it signs the address with (which must never be repeated). */
const CDN = "https://novac2c.cdn.weixin.qq.com/c2c";
const SIGNATURE = "SIGNED-secret-0123";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status });

/** A text message from a person, with the `context_token` the gateway gives it. */
const dm = (
  id: number,
  from: string,
  text: string,
  extra: Partial<WxMessage> = {},
): WxMessage => ({
  message_id: id,
  from_user_id: from,
  message_type: 1,
  item_list: [{ type: 1, text_item: { text } }],
  context_token: `ctx-${id}`,
  ...extra,
});

/** The gateway, the part channels use: `getupdates` with its cursor, and `sendmessage` with its `context_token`. */
function gateway(token = TOKEN) {
  const inbox: { pos: number; message: WxMessage }[] = [];
  const calls: Call[] = [];
  /** Every call of this endpoint fails with this. */
  const fail = new Map<string, () => Response | Error | undefined>();
  /** The `context_token` the gateway accepts for each sender: the latest it issued. */
  const contexts = new Map<string, string>();
  /** An empty `getupdates` is held until the client gives up, as the real one is held up to 35 s. */
  const state = {
    hold: false,
    ticket: "ticket-1",
    /** What `getuploadurl` gives: the whole address, or only the parameter. */
    upload: "full" as "full" | "param",
    /** The address `getuploadurl` gives, when it is not the CDN's. */
    uploadUrl: undefined as string | undefined,
  };
  const gw = {
    inbox,
    calls,
    fail,
    state,
    push(...messages: WxMessage[]) {
      for (const message of messages) {
        inbox.push({ pos: inbox.length + 1, message });
        if (
          message.from_user_id !== undefined &&
          message.context_token !== undefined
        )
          contexts.set(message.from_user_id, message.context_token);
      }
    },
    fetch: (async (url, init) => {
      const endpoint = new URL(url).pathname.split("/").at(-1)!;
      const raw = typeof init.body === "string" ? undefined : init.body;
      const body = JSON.parse(
        raw === undefined ? ((init.body as string | undefined) ?? "{}") : "{}",
      ) as Record<string, any>;
      calls.push({ endpoint, url, headers: init.headers, body, raw });
      const failure = fail.get(endpoint)?.();
      if (failure instanceof Error) throw failure;
      if (failure !== undefined) return failure;
      // The CDN takes no token and answers with the reference of what it kept.
      if (endpoint === "upload")
        return new Response(null, {
          status: 200,
          headers: { "x-encrypted-param": "download-ref-1" },
        });
      if (init.headers.Authorization !== `Bearer ${token}`)
        return json({ ret: -14, errcode: -14, errmsg: "session timeout" });
      if (endpoint === "getconfig")
        return json({ ret: 0, typing_ticket: state.ticket });
      if (endpoint === "sendtyping") return json({ ret: 0 });
      if (endpoint === "getuploadurl")
        return json(
          state.upload === "param"
            ? { upload_param: "up-param-1" }
            : {
                upload_full_url:
                  state.uploadUrl ??
                  `${CDN}/upload?encrypted_query_param=${SIGNATURE}&filekey=${body.filekey}`,
              },
        );
      if (endpoint === "sendmessage") {
        const msg = body.msg as { to_user_id: string; context_token?: string };
        return msg.context_token === contexts.get(msg.to_user_id)
          ? json({ ret: 0 })
          : json({ ret: 1, errmsg: "bad context_token" });
      }
      const cursor = String(body.get_updates_buf ?? "");
      const from = cursor === "" ? 0 : Number(cursor.slice("buf-".length));
      const batch = inbox.filter((item) => item.pos > from);
      if (batch.length === 0) {
        if (state.hold)
          await new Promise<never>((_, reject) =>
            init.signal.addEventListener(
              "abort",
              () => reject(init.signal.reason),
              { once: true },
            ),
          );
        return json({ ret: 0, msgs: [], get_updates_buf: cursor });
      }
      return json({
        ret: 0,
        msgs: batch.map((item) => item.message),
        get_updates_buf: `buf-${batch.at(-1)!.pos}`,
      });
    }) as ChannelFetch,
    of: (endpoint: string): Call[] =>
      calls.filter((sent) => sent.endpoint === endpoint),
    /** The item of each `sendmessage`, in order. */
    items: (): Record<string, any>[] =>
      calls
        .filter((sent) => sent.endpoint === "sendmessage")
        .map((sent) => sent.body.msg.item_list[0]),
    /** The endpoints asked for, leaving out reading and "typing". */
    flow: (): string[] =>
      calls
        .map((sent) => sent.endpoint)
        .filter(
          (name) => !["getupdates", "getconfig", "sendtyping"].includes(name),
        ),
    /** What the bot said: the text of each `sendmessage`, with who it went to. */
    sent: (): { to: string; text: string; context: string | undefined }[] =>
      calls
        .filter((sent) => sent.endpoint === "sendmessage")
        .map((sent) => ({
          to: sent.body.msg.to_user_id,
          text: sent.body.msg.item_list[0].text_item?.text ?? "",
          context: sent.body.msg.context_token,
        })),
  };
  return gw;
}

type Gateway = ReturnType<typeof gateway>;

async function setup(
  gw: Gateway = gateway(),
  tuning: Partial<ChannelsTuning> = {},
  extra: NonNullable<Parameters<typeof world>[0]> = {},
) {
  const clock = { now: 1_000_000 };
  const warnings: string[] = [];
  const w = await world({
    ...extra,
    captain: true,
    tasks: { runs: false },
    warn: (message) => warnings.push(message),
    channels: {
      fetch: gw.fetch,
      timer: false,
      now: () => clock.now,
      backoffBaseMs: 1_000,
      backoffMaxMs: 60_000,
      weixin: { longPollMs: 50, probeMs: 50 },
      weixinLoginPollMs: 50,
      ...tuning,
    },
  });
  const { conversationId } = (await w.client.call("captain", "direct", {})) as {
    conversationId: string;
  };
  await w.watch(conversationId);
  const channels = w.host.product.channels;
  const call = async <A extends keyof ChannelArgs>(
    action: A,
    args: ChannelArgs[A],
  ) => (await w.client.call("channels", action, args)) as ChannelResults[A];
  /** Bound to Captain's conversation unless the fields say otherwise. */
  const add = async (
    fields: Partial<ChannelArgs["add"]> = {},
  ): Promise<ChannelView> =>
    (
      await call("add", {
        platform: "weixin",
        name: "My WeChat",
        token: TOKEN,
        baseUrl: BASE,
        allowedSenders: [ANN],
        target: { kind: "captain" },
        enabled: true,
        ...fields,
      })
    ).channel;
  const view = (id: string): ChannelView =>
    channels.list().find((channel) => channel.id === id)!;
  /** The rows channels wrote, in order. */
  const external = (id = conversationId): MessageView[] =>
    w.rows(id).filter((row) => row.data.channel !== undefined);
  const cursorOf = (id: string) =>
    w.host.db
      .query<{ cursor: string | null }, [string]>(
        "SELECT cursor FROM channel WHERE id = ?",
      )
      .get(id)!.cursor;
  /** A group of the named agents (the first is its steward) and a channel that writes there. */
  async function withMembers(
    names: string[],
    fields: Partial<ChannelArgs["add"]> = {},
  ) {
    const project = await w.project();
    const agents = [];
    for (const name of names) agents.push(await w.agent(name));
    const group = await w.group(
      project.id,
      agents.map((agent) => agent.id),
      "login",
    );
    await w.watch(group.id);
    const channel = await add({
      target: { kind: "group", id: group.id },
      ...fields,
    });
    await channels.tick();
    return { agents, group, channel, project };
  }
  return {
    w,
    gw,
    clock,
    warnings,
    conversationId,
    channels,
    call,
    add,
    view,
    external,
    cursorOf,
    withMembers,
  };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 100));
const lastLine = (row: MessageView) => row.text.split("\n").at(-1);

describe("adding a WeChat channel", () => {
  it("keeps the gateway address in the view, the default when none is given, and the token in no view", async () => {
    const t = await setup();
    const given = await t.add();
    expect(given).toMatchObject({
      platform: "weixin",
      baseUrl: BASE,
      tokenSet: true,
      allowedSenders: [ANN],
    });
    const plain = await t.add({ name: "Plain", baseUrl: undefined });
    expect(plain.baseUrl).toBe(DEFAULT_BASE);
    expect(JSON.stringify(t.channels.list())).not.toContain(TOKEN);
    const row = t.w.host.db
      .query<{ base_url: string; secret: Uint8Array }, [string]>(
        "SELECT base_url, secret FROM channel WHERE id = ?",
      )
      .get(given.id)!;
    expect(row.base_url).toBe(BASE);
    expect(Buffer.from(row.secret).toString("latin1")).not.toContain(TOKEN);
  });

  it("refuses a gateway address the token must not be sent to, without repeating the token", async () => {
    const t = await setup();
    for (const [baseUrl, why] of [
      ["http://ilinkai.weixin.qq.com", /https/],
      ["https://example.com", /under weixin\.qq\.com/],
      ["https://weixin.qq.com.evil.example", /under weixin\.qq\.com/],
      ["https://evilweixin.qq.com", /under weixin\.qq\.com/],
      ["https://user:pw@ilinkai.weixin.qq.com", /credentials/],
      ["not a url", /not a valid URL/],
    ] as const) {
      const error = await t.add({ baseUrl }).then(
        () => undefined,
        (failure: unknown) => failure as Error,
      );
      expect(error?.message, baseUrl).toMatch(why);
      expect(error?.message).not.toContain(TOKEN);
    }
    expect(t.channels.list()).toEqual([]);
    expect(t.gw.calls).toEqual([]);
  });

  it("refuses a token that is not a token and a sender that is not a WeChat id, without repeating the token", async () => {
    const t = await setup();
    await expect(t.add({ token: "has a space SECRET" })).rejects.not.toThrow(
      /SECRET/,
    );
    await expect(t.add({ token: "has a space SECRET" })).rejects.toThrow(
      /not a WeChat bot token/,
    );
    await expect(t.add({ token: "   " })).rejects.toThrow(/needs token/);
    await expect(t.add({ allowedSenders: ["12345"] })).rejects.toThrow(
      /not a WeChat user id/,
    );
    await expect(
      t.add({ allowedSenders: ["ann@example.com"] }),
    ).rejects.toThrow(/not a WeChat user id/);
  });

  it("refuses a gateway address on a platform that has none", async () => {
    const t = await setup();
    await expect(
      t.add({
        platform: "telegram",
        token: "123456:ABC",
        baseUrl: BASE,
        allowedSenders: ["42"],
      }),
    ).rejects.toThrow(/Telegram has no gateway address/);
  });

  it("starts the reader over for another gateway address, and not for the one it has", async () => {
    const t = await setup();
    const channel = await t.add();
    await t.channels.tick();
    t.gw.push(dm(1, ANN, "hello"));
    await t.channels.tick();
    await until(() => t.external().length === 1);
    expect(t.cursorOf(channel.id)).toBe("buf-1");

    await t.call("update", { channelId: channel.id, baseUrl: BASE });
    expect(t.cursorOf(channel.id)).toBe("buf-1");

    await expect(
      t.call("update", {
        channelId: channel.id,
        baseUrl: "http://x.weixin.qq.com",
      }),
    ).rejects.toThrow(/https/);
    await t.call("update", {
      channelId: channel.id,
      baseUrl: "https://ilink2.weixin.qq.com",
    });
    expect(t.view(channel.id).baseUrl).toBe("https://ilink2.weixin.qq.com");
    expect(t.cursorOf(channel.id)).toBeNull();
  });
});

describe("reading", () => {
  it("checks the token against the configured gateway with every header, and drops the backlog", async () => {
    const t = await setup();
    t.gw.push(dm(1, ANN, "old"), dm(2, ANN, "older still"));
    const channel = await t.add();
    expect(t.view(channel.id).status).toBe("connecting");
    await t.channels.tick();
    expect(t.view(channel.id)).toMatchObject({
      status: "connected",
      lastError: null,
    });
    expect(t.w.rows(t.conversationId)).toEqual([]);
    // The probe asks with an empty cursor and learns where the backlog ends; the read starts there.
    expect(
      t.gw.calls.map((sent) => [sent.endpoint, sent.body.get_updates_buf]),
    ).toEqual([
      ["getupdates", ""],
      ["getupdates", "buf-2"],
    ]);
    expect(t.cursorOf(channel.id)).toBe("buf-2");

    const [first, second] = t.gw.calls;
    expect(first!.url).toBe(`${BASE}/ilink/bot/getupdates`);
    for (const sent of t.gw.calls) {
      expect(sent.headers).toMatchObject({
        "Content-Type": "application/json",
        AuthorizationType: "ilink_bot_token",
        "iLink-App-Id": "bot",
        "iLink-App-ClientVersion": "132102",
        Authorization: `Bearer ${TOKEN}`,
      });
      expect(sent.body.base_info).toEqual({ channel_version: "2.4.6" });
      // X-WECHAT-UIN: a decimal uint32, in base64.
      const uin = Buffer.from(
        sent.headers["X-WECHAT-UIN"]!,
        "base64",
      ).toString();
      expect(uin).toMatch(/^\d{1,10}$/);
      expect(Number(uin)).toBeLessThanOrEqual(0xffffffff);
    }
    // A new one for every request.
    const uins = new Set(
      t.gw.calls.map((sent) => sent.headers["X-WECHAT-UIN"]),
    );
    expect(uins.size).toBeGreaterThan(1);
    expect(second!.headers["X-WECHAT-UIN"]).not.toBe(
      first!.headers["X-WECHAT-UIN"],
    );

    t.gw.push(dm(3, ANN, "new"));
    await t.channels.tick();
    await until(() => t.external().length === 1);
    expect(lastLine(t.external()[0]!)).toBe("new");
  });

  it("takes a gateway that holds the first request as nothing waiting, and reads what comes", async () => {
    const t = await setup();
    t.gw.state.hold = true;
    const channel = await t.add();
    await t.channels.tick();
    expect(t.view(channel.id)).toMatchObject({
      status: "connected",
      lastError: null,
    });
    // The empty cursor was asked for once; the long poll that timed out kept the cursor.
    expect(t.cursorOf(channel.id)).toBe("");
    expect(t.gw.of("getupdates")).toHaveLength(2);
    t.gw.state.hold = false;
    t.gw.push(dm(1, ANN, "first"));
    await t.channels.tick();
    await until(() => t.external().length === 1);
    expect(lastLine(t.external()[0]!)).toBe("first");
  });

  it("writes a private text and a transcribed voice message, with the header the host writes", async () => {
    const t = await setup();
    const channel = await t.add();
    await t.channels.tick();
    t.gw.push(
      dm(1, ANN, "plain text"),
      dm(2, ANN, "", {
        item_list: [{ type: 3, voice_item: { text: "spoken words" } }],
      }),
    );
    await t.channels.tick();
    await until(() => t.external().length === 2);
    const [text, voice] = t.external();
    expect(text!.author).toBe("system");
    expect(text!.text).toBe(
      [
        "> weixin · account My WeChat · from ann@im.wechat",
        "",
        "plain text",
      ].join("\n"),
    );
    expect(lastLine(voice!)).toBe("spoken words");
    expect(text!.data.channel).toMatchObject({
      channelId: channel.id,
      platform: "weixin",
      senderId: ANN,
      senderName: ANN,
    });
    expect(t.view(channel.id).lastMessageAt).not.toBeNull();
  });

  it("names a sender once in the header when the id is all the name there is", async () => {
    const t = await setup();
    await t.add();
    await t.channels.tick();
    t.gw.push(dm(1, ANN, "hello"));
    await t.channels.tick();
    await until(() => t.external().length === 1);
    const [header] = t.external()[0]!.text.split("\n");
    expect(header).toBe(`> weixin · account My WeChat · from ${ANN}`);
    expect(header!.split(ANN)).toHaveLength(2);
    expect(header).not.toContain("(id ");
  });

  it("leaves out what is not a private text: other items, bot messages, groups, a message with no id", async () => {
    const t = await setup();
    const channel = await t.add();
    await t.channels.tick();
    t.gw.push(
      // Voice with no transcript, an image, a file, a video, an unknown type.
      dm(1, ANN, "", { item_list: [{ type: 3, voice_item: {} }] }),
      dm(2, ANN, "", { item_list: [{ type: 2 }] }),
      dm(3, ANN, "", { item_list: [{ type: 4 }] }),
      dm(4, ANN, "", { item_list: [{ type: 5 }] }),
      dm(5, ANN, "", { item_list: [{ type: 99 }] }),
      // What the bot itself said, a group message, a message nobody can tell from another.
      dm(6, ANN, "from the bot", { message_type: 2 }),
      dm(7, ANN, "in a group", { group_id: "g1@chatroom" }),
      dm(8, ANN, "no id", { message_id: undefined }),
      dm(9, ANN, "no sender", { from_user_id: undefined }),
      dm(10, ANN, "kept"),
    );
    await t.channels.tick();
    await until(() => t.external().length === 1);
    await pause();
    expect(t.external().map(lastLine)).toEqual(["kept"]);
    expect(t.view(channel.id).droppedCount).toBe(0);
    expect(t.cursorOf(channel.id)).toBe("buf-10");
  });

  it("falls back to seq for the id of a message", async () => {
    const t = await setup();
    await t.add();
    await t.channels.tick();
    t.gw.push(dm(1, ANN, "by seq", { message_id: undefined, seq: 5 }));
    await t.channels.tick();
    await until(() => t.external().length === 1);
    expect(lastLine(t.external()[0]!)).toBe("by seq");
  });

  it("drops a sender who is not on the list, and counts it", async () => {
    const t = await setup();
    const channel = await t.add();
    await t.channels.tick();
    t.gw.push(dm(1, BO, "let me in"), dm(2, BO, "again"));
    await t.channels.tick();
    expect(t.view(channel.id)).toMatchObject({
      status: "connected",
      droppedCount: 2,
      lastMessageAt: null,
    });
    expect(t.w.rows(t.conversationId)).toEqual([]);
    expect(t.gw.sent()).toEqual([]);
  });

  it("does not replay after a restart, and a crash before the position was saved writes nothing twice", async () => {
    const t = await setup();
    const channel = await t.add();
    await t.channels.tick();
    t.gw.push(dm(1, ANN, "one"), dm(2, ANN, "two"));
    await t.channels.tick();
    await until(() => t.external().length === 2);

    // Restart: the reader is made again, from the saved position, and asks with it.
    await t.channels.stop();
    t.channels.start();
    const before = t.gw.calls.length;
    t.gw.push(dm(3, ANN, "three"));
    await t.channels.tick();
    await until(() => t.external().length === 3);
    // What the reader asks with; showing "typing" for the replies is not reading.
    expect(
      t.gw.calls
        .slice(before)
        .filter((sent) => sent.endpoint === "getupdates")
        .map((sent) => sent.body.get_updates_buf),
    ).toEqual(["buf-2"]);

    // A crash between writing a message and saving the position: the batch is read again, and
    // every message of it is the same message as before.
    t.w.host.db
      .query("UPDATE channel SET cursor = 'buf-1' WHERE id = ?")
      .run(channel.id);
    await t.channels.stop();
    t.channels.start();
    await t.channels.tick();
    await pause();
    expect(t.external().map(lastLine)).toEqual(["one", "two", "three"]);
  });

  it("turns on again with the backlog dropped", async () => {
    const t = await setup();
    const channel = await t.add();
    await t.channels.tick();
    await t.call("setEnabled", { channelId: channel.id, enabled: false });
    t.gw.push(dm(1, ANN, "while you were away"));
    await t.call("setEnabled", { channelId: channel.id, enabled: true });
    await t.channels.tick();
    t.gw.push(dm(2, ANN, "back"));
    await t.channels.tick();
    await until(() => t.external().length === 1);
    expect(lastLine(t.external()[0]!)).toBe("back");
  });

  it("is an error when ret or errcode is not 0, keeps the position, and retries with backoff", async () => {
    const t = await setup();
    const channel = await t.add();
    await t.channels.tick();
    t.gw.push(dm(1, ANN, "one"));
    await t.channels.tick();
    await until(() => t.external().length === 1);

    t.gw.fail.set("getupdates", () => json({ ret: 5, errmsg: "busy" }));
    await t.channels.tick();
    expect(t.view(channel.id)).toMatchObject({
      status: "error",
      lastError: expect.stringMatching(/ret=5, errcode=0.*busy/),
      retryAt: t.clock.now + 1_000,
    });
    t.clock.now += 1_000;
    t.gw.fail.set("getupdates", () =>
      json({ ret: 0, errcode: 7, errmsg: "odd" }),
    );
    await t.channels.tick();
    expect(t.view(channel.id)).toMatchObject({
      status: "error",
      lastError: expect.stringMatching(/ret=0, errcode=7/),
      retryAt: t.clock.now + 2_000,
    });
    expect(t.cursorOf(channel.id)).toBe("buf-1");

    t.gw.fail.clear();
    t.clock.now += 2_000;
    t.gw.push(dm(2, ANN, "two"));
    await t.channels.tick();
    await until(() => t.external().length === 2);
    expect(t.view(channel.id)).toMatchObject({
      status: "connected",
      retryAt: null,
    });
  });

  it("shows an HTTP error and a body that is not JSON, and recovers", async () => {
    const t = await setup();
    const channel = await t.add();
    await t.channels.tick();
    t.gw.fail.set(
      "getupdates",
      () => new Response("bad gateway", { status: 502 }),
    );
    await t.channels.tick();
    expect(t.view(channel.id).lastError).toBe(
      "WeChat getupdates failed (HTTP 502)",
    );
    t.clock.now += 1_000;
    t.gw.fail.set("getupdates", () => new Response("<html>", { status: 200 }));
    await t.channels.tick();
    expect(t.view(channel.id).lastError).toMatch(/unreadable response/);
    t.gw.fail.clear();
    t.clock.now += 2_000;
    await t.channels.tick();
    expect(t.view(channel.id).status).toBe("connected");
  });

  it("stops on -14 in ret or in errcode until the token is replaced", async () => {
    for (const stale of [{ ret: -14 }, { errcode: -14 }]) {
      const t = await setup();
      const channel = await t.add();
      await t.channels.tick();
      t.gw.fail.set("getupdates", () =>
        json({ ...stale, errmsg: "session timeout" }),
      );
      await t.channels.tick();
      expect(t.view(channel.id)).toMatchObject({
        status: "needs_reauth",
        retryAt: null,
        lastError: expect.stringMatching(/stale.*log in again/),
      });
      expect(t.view(channel.id).lastError).not.toContain(TOKEN);
      const calls = t.gw.calls.length;
      t.clock.now += 3_600_000;
      await t.channels.tick();
      expect(t.gw.calls.length).toBe(calls);

      t.gw.fail.clear();
      await t.call("update", { channelId: channel.id, token: TOKEN });
      await t.channels.tick();
      expect(t.view(channel.id)).toMatchObject({
        status: "connected",
        lastError: null,
      });
    }
  });

  it("says the token is refused when the first check is answered with -14", async () => {
    const t = await setup(gateway("another-token"));
    const channel = await t.add();
    await t.channels.tick();
    expect(t.view(channel.id)).toMatchObject({
      status: "needs_reauth",
      lastError: expect.stringMatching(/rejected the bot token/),
    });
    expect(t.view(channel.id).lastError).not.toContain(TOKEN);
    expect(JSON.stringify(t.warnings)).not.toContain(TOKEN);
    expect(t.gw.calls).toHaveLength(1);
  });

  it("does not count a long poll that gets no answer in time as a failure", async () => {
    const t = await setup();
    const channel = await t.add();
    await t.channels.tick();
    t.gw.state.hold = true;
    for (let round = 0; round < 3; round++) await t.channels.tick();
    expect(t.view(channel.id)).toMatchObject({
      status: "connected",
      lastError: null,
      retryAt: null,
    });
    expect(t.cursorOf(channel.id)).toBe("");
    t.gw.state.hold = false;
    t.gw.push(dm(1, ANN, "after the wait"));
    await t.channels.tick();
    await until(() => t.external().length === 1);
  });

  it("uses the timeout the gateway suggests for the next long poll", async () => {
    const t = await setup(gateway(), {
      weixin: { longPollMs: 10_000, probeMs: 50 },
    });
    const channel = await t.add();
    const seen: number[] = [];
    const inner = t.gw.fetch;
    // A reply that suggests 30 ms: a held poll must then end in about that time, not in 10 s.
    t.gw.fail.set("getupdates", () =>
      json({
        ret: 0,
        msgs: [],
        get_updates_buf: "",
        longpolling_timeout_ms: 30,
      }),
    );
    await t.channels.tick();
    t.gw.fail.clear();
    t.gw.state.hold = true;
    const started = Date.now();
    await t.channels.tick();
    seen.push(Date.now() - started);
    expect(seen[0]).toBeLessThan(2_000);
    expect(t.view(channel.id).status).toBe("connected");
    expect(inner).toBe(t.gw.fetch);
  });

  it("shows a network error and retries with growing backoff", async () => {
    const t = await setup();
    const channel = await t.add();
    t.gw.fail.set("getupdates", () => new Error("connect ECONNREFUSED"));
    await t.channels.tick();
    expect(t.view(channel.id)).toMatchObject({
      status: "error",
      lastError: "connect ECONNREFUSED",
      retryAt: t.clock.now + 1_000,
    });
    t.clock.now += 1_000;
    await t.channels.tick();
    expect(t.view(channel.id).retryAt).toBe(t.clock.now + 2_000);
    t.gw.fail.clear();
    t.clock.now += 2_000;
    await t.channels.tick();
    expect(t.view(channel.id)).toMatchObject({
      status: "connected",
      retryAt: null,
    });
  });
});

describe("answering back", () => {
  it("sends the agent's reply to the sender, with the latest context_token of that sender", async () => {
    const { models } = scriptedModels(() => say("Nothing urgent today."));
    const t = await setup(gateway(), {}, { models });
    await t.add();
    await t.channels.tick();
    t.gw.push(dm(1, ANN, "what is on my plate today?"));
    await t.channels.tick();
    await until(() => t.gw.sent().length === 1);
    expect(t.gw.sent()).toEqual([
      { to: ANN, text: "Nothing urgent today.", context: "ctx-1" },
    ]);
    const sent = t.gw.of("sendmessage")[0]!;
    expect(sent.url).toBe(`${BASE}/ilink/bot/sendmessage`);
    expect(sent.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(sent.body.msg).toMatchObject({
      from_user_id: "",
      message_type: 2,
      message_state: 2,
      item_list: [{ type: 1, text_item: { text: "Nothing urgent today." } }],
    });
    expect(sent.body.msg.client_id).toMatch(/^eta-weixin-/);
    expect(sent.body.base_info).toEqual({ channel_version: "2.4.6" });
    // The message itself is not echoed back.
    await pause();
    expect(t.gw.sent()).toHaveLength(1);

    // The next message brings a new token, and the reply uses it.
    t.gw.push(dm(2, ANN, "and tomorrow?"));
    await t.channels.tick();
    await until(() => t.gw.sent().length === 2);
    expect(t.gw.sent()[1]!.context).toBe("ctx-2");
  });

  it("keeps two senders apart: each reply goes to the one it answers, with that one's token", async () => {
    const { models } = scriptedModels((request) => {
      const ids = [...request.last.matchAll(/from (\S+@im\.wechat)/g)];
      return say(`reply-to-${ids.at(-1)?.[1]}`);
    });
    const t = await setup(gateway(), {}, { models });
    await t.add({ allowedSenders: [ANN, BO] });
    await t.channels.tick();
    t.gw.push(dm(1, ANN, "first"), dm(2, BO, "second"));
    await t.channels.tick();
    await until(() => t.gw.sent().length === 2);
    await pause();
    expect(t.gw.sent().sort((a, b) => a.to.localeCompare(b.to))).toEqual([
      { to: ANN, text: `reply-to-${ANN}`, context: "ctx-1" },
      { to: BO, text: `reply-to-${BO}`, context: "ctx-2" },
    ]);
  });

  it("says in lastError why a reply was not sent when there is no context_token, sends nothing, and keeps reading", async () => {
    const { models } = scriptedModels(() => say("ok"));
    const t = await setup(gateway(), {}, { models });
    const channel = await t.add();
    await t.channels.tick();
    t.gw.push(
      dm(1, ANN, "no token with this one", { context_token: undefined }),
    );
    await t.channels.tick();
    await until(() => t.view(channel.id).lastError !== null);
    expect(t.view(channel.id)).toMatchObject({
      status: "connected",
      lastError: expect.stringMatching(/Reply not sent.*context_token/),
    });
    expect(t.gw.of("sendmessage")).toEqual([]);
    expect(
      t.warnings.some((line) => line.includes("sending a reply failed")),
    ).toBe(true);
    expect(t.warnings.join("\n")).not.toContain(TOKEN);

    // A message with a token is answered, and the error goes.
    t.gw.push(dm(2, ANN, "with one"));
    await t.channels.tick();
    await until(() => t.gw.sent().length === 1);
    await until(() => t.view(channel.id).lastError === null);
  });

  it("keeps a send the gateway refuses as the channel's error, without the token, and does not try again", async () => {
    const { models } = scriptedModels(() => say("ok"));
    const t = await setup(gateway(), {}, { models });
    const channel = await t.add();
    await t.channels.tick();
    t.gw.fail.set("sendmessage", () =>
      json({ ret: 1, errmsg: "context expired" }),
    );
    t.gw.push(dm(1, ANN, "one"));
    await t.channels.tick();
    await until(() => t.view(channel.id).lastError !== null);
    expect(t.view(channel.id)).toMatchObject({
      status: "connected",
      lastError: expect.stringMatching(/Reply not sent.*context expired/),
    });
    expect(t.view(channel.id).lastError).not.toContain(TOKEN);
    await pause();
    expect(t.gw.of("sendmessage")).toHaveLength(1);
  });

  it("splits a text over 4000 characters into pieces in order, and cuts nothing", async () => {
    const lines = Array.from({ length: 1000 }, (_, i) => `line ${i}`).join(
      "\n",
    );
    const flat = "a".repeat(4000) + "b".repeat(100);
    const { models } = scriptedModels((request) =>
      say(request.last.includes("as lines") ? lines : flat),
    );
    const t = await setup(gateway(), {}, { models });
    await t.add();
    await t.channels.tick();
    t.gw.push(dm(1, ANN, "one long block"));
    await t.channels.tick();
    await until(() => t.gw.sent().length === 2);
    expect(t.gw.sent().map((sent) => sent.text.length)).toEqual([4000, 100]);
    expect(
      t.gw
        .sent()
        .map((sent) => sent.text)
        .join(""),
    ).toBe(flat);
    // Every piece of one reply carries the same token.
    expect(new Set(t.gw.sent().map((sent) => sent.context)).size).toBe(1);

    t.gw.push(dm(2, ANN, "give it as lines"));
    await t.channels.tick();
    await until(() => t.gw.sent().length > 2);
    await pause();
    const texts = t.gw
      .sent()
      .slice(2)
      .map((sent) => sent.text);
    expect(texts.length).toBeGreaterThan(1);
    expect(texts.every((text) => text.length <= 4000)).toBe(true);
    expect(texts.join("\n")).toBe(lines);
  });

  it("puts the speaker's name before each reply in a group of two agents, and not in a group of one", async () => {
    const { models } = scriptedModels(() => say("on it"));
    const t = await setup(gateway(), {}, { models });
    await t.withMembers(["Ada", "Forge"]);
    t.gw.push(dm(1, ANN, "anyone?"), dm(2, ANN, "/to_forge you then"));
    await t.channels.tick();
    await until(() => t.gw.sent().length === 2);
    expect(
      t.gw
        .sent()
        .map((sent) => sent.text)
        .sort(),
    ).toEqual(["Ada：\non it", "Forge：\non it"]);

    const alone = await setup(gateway(), {}, { models });
    await alone.withMembers(["Ada"]);
    alone.gw.push(dm(1, ANN, "hello"));
    await alone.channels.tick();
    await until(() => alone.gw.sent().length === 1);
    expect(alone.gw.sent()[0]!.text).toBe("on it");
  });

  it("sends nothing for a turn the user started in eta", async () => {
    const { models } = scriptedModels(() => say("noted"));
    const t = await setup(gateway(), {}, { models });
    await t.add();
    await t.channels.tick();
    const typed = await t.w.send(t.conversationId, "typed in eta");
    await t.w.settled(t.conversationId, typed.replies[0]!.id);
    await pause();
    expect(t.gw.sent()).toEqual([]);
  });
});

describe("showing typing", () => {
  const typings = (t: Awaited<ReturnType<typeof setup>>) =>
    t.gw.of("sendtyping").map((sent) => sent.body);
  /** Only the repeat is faked, so the beat of "typing" is ours to move and nothing else waits on a fake clock. */
  const fakeBeat = () =>
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const beat = (ms: number) => vi.advanceTimersByTime(ms);

  it("asks for the sender's ticket once, shows typing with it every 4 seconds, and takes it away when the reply is sent", async () => {
    const hold = gate();
    const { models, requests } = scriptedModels(async () => {
      await hold.opened;
      return say("done");
    });
    const t = await setup(gateway(), {}, { models });
    const channel = await t.add();
    await t.channels.tick();
    fakeBeat();
    try {
      t.gw.push(dm(1, ANN, "think about it"));
      await t.channels.tick();
      await until(() => requests.length === 1);
      await until(() => typings(t).length === 1);
      const config = t.gw.of("getconfig");
      expect(config).toHaveLength(1);
      expect(config[0]!.url).toBe(`${BASE}/ilink/bot/getconfig`);
      expect(config[0]!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
      expect(config[0]!.body).toMatchObject({
        ilink_user_id: ANN,
        context_token: "ctx-1",
        base_info: { channel_version: "2.4.6" },
      });
      const first = t.gw.of("sendtyping")[0]!;
      expect(first.url).toBe(`${BASE}/ilink/bot/sendtyping`);
      expect(first.headers.Authorization).toBe(`Bearer ${TOKEN}`);
      expect(first.body).toMatchObject({
        ilink_user_id: ANN,
        typing_ticket: "ticket-1",
        status: 1,
        base_info: { channel_version: "2.4.6" },
      });
      expect(first.body).not.toHaveProperty("context_token");

      beat(3_999);
      await pause();
      expect(typings(t)).toHaveLength(1);
      beat(1);
      await until(() => typings(t).length === 2);
      expect(typings(t)[1]).toMatchObject({ status: 1 });
      expect(t.gw.of("getconfig")).toHaveLength(1);

      hold.open();
      await until(() => t.gw.sent().length === 1);
      await until(() => typings(t).length === 3);
      expect(typings(t)[2]).toMatchObject({
        ilink_user_id: ANN,
        typing_ticket: "ticket-1",
        status: 2,
      });
      expect(vi.getTimerCount()).toBe(0);
      beat(20_000);
      await pause();
      expect(typings(t)).toHaveLength(3);
      expect(t.view(channel.id)).toMatchObject({
        status: "connected",
        lastError: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows nothing when the gateway gives no ticket, and still answers", async () => {
    const { models } = scriptedModels(() => say("ok"));
    const gw = gateway();
    gw.state.ticket = "";
    const t = await setup(gw, {}, { models });
    const channel = await t.add();
    await t.channels.tick();
    t.gw.push(dm(1, ANN, "one"));
    await t.channels.tick();
    await until(() => t.gw.sent().length === 1);
    await pause();
    expect(t.gw.of("getconfig")).toHaveLength(1);
    expect(t.gw.of("sendtyping")).toEqual([]);
    expect(t.view(channel.id)).toMatchObject({
      status: "connected",
      lastError: null,
    });
  });

  it("does not wait for it, does not count it as the channel's error, and warns once without the token", async () => {
    const { models } = scriptedModels(() => say("ok"));
    const t = await setup(gateway(), {}, { models });
    const channel = await t.add();
    await t.channels.tick();
    t.gw.fail.set("getconfig", () => json({ ret: 1, errmsg: "no config" }));
    t.gw.push(dm(1, ANN, "one"));
    await t.channels.tick();
    await until(() => t.gw.sent().length === 1);
    expect(t.gw.sent()[0]).toMatchObject({ to: ANN, text: "ok" });
    expect(t.gw.of("sendtyping")).toEqual([]);
    expect(t.view(channel.id)).toMatchObject({
      status: "connected",
      lastError: null,
    });
    const warned = t.warnings.filter((line) => line.includes('"typing"'));
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("no config");
    expect(t.warnings.join("\n")).not.toContain(TOKEN);
  });

  it("shows none for a turn the user typed in eta", async () => {
    const { models } = scriptedModels(() => say("noted"));
    const t = await setup(gateway(), {}, { models });
    await t.add();
    await t.channels.tick();
    const typed = await t.w.send(t.conversationId, "typed in eta");
    await t.w.settled(t.conversationId, typed.replies[0]!.id);
    await pause();
    expect(t.gw.of("getconfig")).toEqual([]);
    expect(t.gw.of("sendtyping")).toEqual([]);
  });

  it("stops and takes the mark away when the user stops the turn", async () => {
    const { models } = scriptedModels(() => HANG);
    const t = await setup(gateway(), {}, { models });
    await t.add();
    await t.channels.tick();
    fakeBeat();
    try {
      t.gw.push(dm(1, ANN, "never answered"));
      await t.channels.tick();
      await until(() => typings(t).length === 1);
      beat(4_000);
      await until(() => typings(t).length === 2);

      await t.w.client.call("conversations", "stop", {
        conversationId: t.conversationId,
      });
      await until(() => typings(t).length === 3);
      expect(typings(t)[2]).toMatchObject({ status: 2 });
      expect(vi.getTimerCount()).toBe(0);
      beat(20_000);
      await pause();
      expect(typings(t)).toHaveLength(3);
      expect(t.gw.sent()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("deciding a task draft by command", () => {
  const taskCount = (t: Awaited<ReturnType<typeof setup>>) =>
    (
      t.w.host.db
        .query<{ n: number }, []>("SELECT COUNT(*) AS n FROM task")
        .get() as { n: number }
    ).n;
  /** A group with Ada, a token for ANN (she wrote once), and a draft for each title, offered to her. */
  async function waiting(titles: string[]) {
    const t = await setup();
    const { agents, group } = await t.withMembers(["Ada"]);
    let next = 1;
    const say = async (text: string, from = ANN) => {
      const before = t.gw.sent().length;
      t.gw.push(dm(next++, from, text));
      await t.channels.tick();
      await until(() => t.gw.sent().length === before + 1);
      return t.gw.sent().at(-1)!.text;
    };
    await say("/pending");
    for (const title of titles)
      t.w.host.product.board.draft({
        conversationId: group.id,
        agentId: agents[0]!.id,
        draft: { title, goal: "g", acceptance: "a", workspace: "local" },
      });
    await until(() => t.gw.sent().length === 1 + titles.length);
    const offered = (title: string) =>
      t.gw.sent().find((sent) => sent.text.includes(title))!.text;
    const codeOf = (title: string) =>
      /\/accept ([0-9a-f]+) to accept/.exec(offered(title))![1]!;
    return { t, agents, group, say, offered, codeOf };
  }

  it("puts the draft's code and the two commands in the words that offer it", async () => {
    const { t, offered, codeOf } = await waiting(["Fix login"]);
    const code = codeOf("Fix login");
    expect(code).toMatch(/^[0-9a-f]{4,}$/);
    expect(offered("Fix login")).toContain(
      `Reply /accept ${code} to accept it or /discard ${code} to discard it. To change it first, open it in eta.`,
    );
    // /pending offers it again, with the same code.
    t.gw.push(dm(50, ANN, "/pending"));
    await t.channels.tick();
    expect(t.gw.sent().at(-1)!.text).toBe(offered("Fix login"));
  });

  it("accepts the draft the code names, once, and says it is gone after", async () => {
    const { t, say, codeOf } = await waiting(["Fix login"]);
    expect(await say(`/accept ${codeOf("Fix login")}`)).toBe(
      "Accepted: #1 Fix login",
    );
    expect(taskCount(t)).toBe(1);
    expect(await say(`/accept ${codeOf("Fix login")}`)).toBe(
      "That draft is not here any more",
    );
    expect(taskCount(t)).toBe(1);
  });

  it("discards the draft the code names and makes no task", async () => {
    const { t, say, codeOf } = await waiting(["Fix login"]);
    expect(await say(`/discard ${codeOf("Fix login")}`)).toBe(
      "Discarded, no task was made",
    );
    expect(taskCount(t)).toBe(0);
    expect(await say("/discard")).toBe("Nothing is waiting for you.");
  });

  it("takes the one draft that waits when there is no code, and answers in the channel's language", async () => {
    const { t, say } = await waiting(["Fix login"]);
    await t.call("update", {
      channelId: t.channels.list()[0]!.id,
      language: "zh",
    });
    await t.channels.tick();
    expect(await say("/accept")).toBe("已接受:#1 Fix login");
    expect(taskCount(t)).toBe(1);
  });

  it("does not choose between several drafts: it lists their codes, and a code decides only its own", async () => {
    const { t, say, codeOf } = await waiting(["Alpha task", "Beta task"]);
    const asked = await say("/accept");
    expect(asked).toContain("Several drafts are waiting");
    expect(asked).toContain(`/accept ${codeOf("Alpha task")} - Alpha task`);
    expect(asked).toContain(`/accept ${codeOf("Beta task")} - Beta task`);
    expect(taskCount(t)).toBe(0);
    expect(codeOf("Alpha task")).not.toBe(codeOf("Beta task"));

    // The code of the second still names it after the first is decided.
    expect(await say(`/discard ${codeOf("Alpha task")}`)).toBe(
      "Discarded, no task was made",
    );
    expect(await say(`/accept ${codeOf("Beta task")}`)).toBe(
      "Accepted: #1 Beta task",
    );
    expect(taskCount(t)).toBe(1);
  });

  it("says a code that names nothing names nothing: unknown, too short, or another conversation's", async () => {
    const { t, say, codeOf, agents } = await waiting(["Fix login"]);
    expect(await say("/accept ffff")).toBe("That draft is not here any more");
    expect(await say(`/accept ${codeOf("Fix login").slice(0, 2)}`)).toBe(
      "That draft is not here any more",
    );
    expect(taskCount(t)).toBe(0);

    // A draft of a conversation the channel does not write into is not reachable from it.
    const project = await t.w.project();
    const other = await t.w.group(project.id, [agents[0]!.id], "other");
    t.w.host.product.board.draft({
      conversationId: other.id,
      agentId: agents[0]!.id,
      draft: {
        title: "Elsewhere",
        goal: "g",
        acceptance: "a",
        workspace: "local",
      },
    });
    const row = t.w.host.db
      .query<{ id: string }, []>(
        "SELECT id FROM message WHERE kind = 'task_draft' AND data LIKE '%Elsewhere%'",
      )
      .get()!;
    const elsewhere = createHash("sha256")
      .update(row.id)
      .digest("hex")
      .slice(0, 8);
    expect(await say(`/accept ${elsewhere}`)).toBe(
      "That draft is not here any more",
    );
    expect(taskCount(t)).toBe(0);
  });

  it("does nothing for a sender who is not listed", async () => {
    const { t, codeOf } = await waiting(["Fix login"]);
    const channel = t.channels.list()[0]!;
    const before = t.gw.sent().length;
    t.gw.push(dm(60, BO, `/accept ${codeOf("Fix login")}`));
    await t.channels.tick();
    await pause();
    expect(t.gw.sent()).toHaveLength(before);
    expect(taskCount(t)).toBe(0);
    expect(t.view(channel.id).droppedCount).toBe(1);
  });

  it("lists /accept and /discard in /help, and they are not offered as words when a platform has buttons", async () => {
    const { say } = await waiting([]);
    const help = await say("/help");
    expect(help).toMatch(/\/accept - Accept a task draft/);
    expect(help).toMatch(/\/discard - Discard a task draft/);
  });

  it("names a draft with a longer code when another draft's starts the same", () => {
    const hashOf = (id: string) =>
      createHash("sha256").update(id).digest("hex").slice(0, 16);
    const seen = new Map<string, string>();
    let pair: [string, string] | undefined;
    for (let i = 0; pair === undefined; i += 1) {
      const id = `draft-${i}`;
      const head = hashOf(id).slice(0, 4);
      const other = seen.get(head);
      if (other === undefined) seen.set(head, id);
      else pair = [other, id];
    }
    const [one, two] = pair;
    const confirmed: string[] = [];
    const rows = [one, two].map((id) => ({
      id,
      conversationId: "c1",
      data: { title: id, description: "" },
    })) as unknown as MessageView[];
    const decisions = createDecisions({
      board: {
        confirmDraft: ({ messageId }) => {
          confirmed.push(messageId);
          return { task: { number: 1, title: messageId } };
        },
        discardDraft: () => ({}),
      },
      timeline: {
        get: (id) => rows.find((row) => row.id === id),
        pendingDraftsBefore: () => rows,
      },
      inbox: { list: () => [] },
      proposals: {
        pending: () => [],
        decide: () => Promise.reject(new Error("no proposals")),
      },
      agentName: () => undefined,
      answer: () => Promise.resolve({ answered: true }),
    });
    const codes = rows.map(
      (row) =>
        /\/accept ([0-9a-f]+) to accept/.exec(
          decisions.draftPrompt(row)("en", false).text,
        )![1]!,
    );
    expect(codes[0]).not.toBe(codes[1]);
    for (const [index, code] of codes.entries()) {
      expect(code.length).toBeGreaterThan(4);
      expect(hashOf(rows[index]!.id).startsWith(code)).toBe(true);
    }
    return (async () => {
      // The shared four characters name both, so nothing is decided.
      const shared = hashOf(one).slice(0, 4);
      expect(
        await decisions.decideByCode("accept", shared, "c1", "en"),
      ).toContain("Several drafts are waiting");
      expect(confirmed).toEqual([]);
      expect(
        await decisions.decideByCode("accept", codes[1]!, "c1", "en"),
      ).toBe(`Accepted: #1 ${two}`);
      expect(confirmed).toEqual([two]);
    })();
  });
});

describe("answering an agent's question by command", () => {
  const hashOf = (id: string) =>
    createHash("sha256").update(id).digest("hex").slice(0, 16);

  /** A question as the inbox lists it. */
  const question = (
    id: string,
    over: Partial<InteractionView> = {},
  ): InteractionView => ({
    id,
    sessionId: "s",
    questionId: "q",
    agentId: "a",
    conversationId: "c1",
    replyId: null,
    prompt: `Question ${id}`,
    options: ["red", "blue", "green"],
    multi: false,
    status: "pending",
    answer: null,
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  });

  /** The decisions over these questions; what was answered, and for which, is kept. */
  function asking(questions: InteractionView[], answered = true) {
    const given: { id: string; response: unknown }[] = [];
    const decisions = createDecisions({
      board: {
        confirmDraft: () => ({ task: { number: 1, title: "t" } }),
        discardDraft: () => ({}),
      },
      timeline: { get: () => undefined, pendingDraftsBefore: () => [] },
      inbox: { list: () => questions },
      proposals: {
        pending: () => [],
        decide: () => Promise.reject(new Error("no proposals")),
      },
      agentName: () => undefined,
      answer: (id, response) => {
        given.push({ id, response });
        return Promise.resolve({ answered });
      },
    });
    const answer = (args: string, conversationId = "c1") =>
      decisions.answerByCode(args, conversationId, "en");
    return { decisions, given, answer };
  }

  it("takes a number or the text of an option, ignoring case and outer space, or x for no answer", async () => {
    const { answer, given } = asking([question("one")]);
    expect(await answer("2")).toBe("Answered: blue");
    expect(await answer("  GREEN ")).toBe("Answered: green");
    expect(await answer("x")).toBe("No answer given");
    expect(await answer("不回答")).toBe("No answer given");
    expect(given.map((entry) => entry.response)).toEqual([
      { kind: "selection", selections: ["blue"] },
      { kind: "selection", selections: ["green"] },
      { kind: "none" },
      { kind: "none" },
    ]);
    expect(new Set(given.map((entry) => entry.id))).toEqual(new Set(["one"]));
  });

  it("does not guess: a number past the options or words that are none of them list the options and answer nothing", async () => {
    const { answer, given } = asking([question("one")]);
    for (const wrong of ["4", "0", "purple", "1 2"]) {
      const told = await answer(wrong);
      expect(told).toContain(`"${wrong}" is not one of the options.`);
      expect(told).toContain("1. red\n2. blue\n3. green");
      expect(told).toContain("Reply /answer 2");
    }
    expect(given).toEqual([]);
  });

  it("takes several options for a question that allows them, by number or text, once each", async () => {
    const { answer, given } = asking([question("one", { multi: true })]);
    expect(await answer("1,3")).toBe("Answered: red, green");
    expect(await answer("blue green")).toBe("Answered: blue, green");
    expect(await answer("3, 3，1")).toBe("Answered: green, red");
    expect(given.map((entry) => entry.response)).toEqual([
      { kind: "selection", selections: ["red", "green"] },
      { kind: "selection", selections: ["blue", "green"] },
      { kind: "selection", selections: ["green", "red"] },
    ]);
    expect(await answer("1,9")).toContain("is not one of the options");
    expect(given).toHaveLength(3);
  });

  it("takes all the words as the answer to a question with no options", async () => {
    const { answer, given } = asking([question("one", { options: [] })]);
    expect(await answer("use the blue one, please")).toBe(
      "Answered: use the blue one, please",
    );
    expect(given[0]!.response).toEqual({
      kind: "freeform",
      text: "use the blue one, please",
    });
  });

  it("shows the question again when no answer comes with it", async () => {
    const { answer, given } = asking([question("one")]);
    const told = await answer("");
    expect(told).toContain("Question one");
    expect(told).toContain("1. red");
    expect(given).toEqual([]);
  });

  it("does not choose between several questions: it lists their codes, and a code answers only its own", async () => {
    const { answer, given } = asking([
      question("one", { prompt: "Which colour?" }),
      question("two", { prompt: "Which size?", options: ["S", "L"] }),
    ]);
    const asked = await answer("2");
    expect(asked).toContain("Several questions are waiting");
    expect(asked).toContain(
      `/answer ${hashOf("one").slice(0, 4)} - Which colour?`,
    );
    expect(asked).toContain(
      `/answer ${hashOf("two").slice(0, 4)} - Which size?`,
    );
    expect(given).toEqual([]);

    expect(await answer(`${hashOf("two").slice(0, 4)} 2`)).toBe("Answered: L");
    expect(await answer(`${hashOf("one").toUpperCase()} blue`)).toBe(
      "Answered: blue",
    );
    expect(given).toEqual([
      { id: "two", response: { kind: "selection", selections: ["L"] } },
      { id: "one", response: { kind: "selection", selections: ["blue"] } },
    ]);
  });

  it("takes a code shorter than four characters for no code, so with several waiting it names nothing", async () => {
    const { answer, given } = asking([question("one"), question("two")]);
    expect(await answer(`${hashOf("one").slice(0, 3)} 2`)).toContain(
      "Several questions are waiting",
    );
    expect(given).toEqual([]);
  });

  it("names a question with a longer code when another one's starts the same", async () => {
    const seen = new Map<string, string>();
    let pair: [string, string] | undefined;
    for (let i = 0; pair === undefined; i += 1) {
      const id = `question-${i}`;
      const head = hashOf(id).slice(0, 4);
      const other = seen.get(head);
      if (other === undefined) seen.set(head, id);
      else pair = [other, id];
    }
    const [one, two] = pair;
    const { decisions, answer, given } = asking([question(one), question(two)]);
    const codes = [one, two].map(
      (id) =>
        /\/answer ([0-9a-f]+) 2/.exec(
          decisions.questionPrompt(question(id))("en", false, true).text,
        )![1]!,
    );
    expect(codes[0]).not.toBe(codes[1]);
    for (const [index, code] of codes.entries()) {
      expect(code.length).toBeGreaterThan(4);
      expect(hashOf([one, two][index]!).startsWith(code)).toBe(true);
    }
    // The four they share name both, so nothing is answered.
    expect(await answer(`${hashOf(one).slice(0, 4)} 2`)).toContain(
      "Several questions are waiting",
    );
    expect(given).toEqual([]);
    expect(await answer(`${codes[1]} 2`)).toBe("Answered: blue");
    expect(given.map((entry) => entry.id)).toEqual([two]);
  });

  it("answers only a question of the conversation the channel writes into, and only one still waiting", async () => {
    const { answer, given } = asking([
      question("elsewhere", { conversationId: "c2" }),
      question("settled", { status: "answered" }),
    ]);
    expect(await answer("2")).toBe(
      "That question is not waiting for an answer any more",
    );
    expect(await answer("")).toBe("Nothing is waiting for you.");
    expect(await answer(`${hashOf("elsewhere")} 2`)).toBe(
      "That question is not waiting for an answer any more",
    );
    expect(given).toEqual([]);
  });

  it("says the agent is gone when the answer reaches no one", async () => {
    const { answer } = asking([question("one")], false);
    await expect(answer("2")).rejects.toThrow(
      "The agent is no longer waiting for that answer",
    );
  });

  it("says how to answer only where the platform takes /answer; elsewhere words still say to answer in eta, and buttons are as they were", () => {
    const { decisions } = asking([]);
    const single = decisions.questionPrompt(question("one"));
    const multi = decisions.questionPrompt(question("one", { multi: true }));
    const free = decisions.questionPrompt(question("one", { options: [] }));

    // Buttons: the same as before, and nothing about /answer.
    expect(single("en").text).not.toContain("/answer");
    expect(
      single("en")
        .buttons.flat()
        .map((button) => button.label),
    ).toEqual(["red", "blue", "green", "No answer"]);
    // No buttons and no /answer: it is answered in eta.
    for (const prompt of [multi, free, single]) {
      const said = prompt("en", false);
      expect(said.text).toContain("Answer it in eta.");
      expect(said.text).not.toContain("/answer");
      expect(said.buttons).toEqual([]);
    }
    // No buttons and /answer: the options are numbered and the way to answer is said, for each kind.
    expect(single("en", false, true).text).toContain("Reply /answer 2");
    expect(multi("en", false, true).text).toContain("Reply /answer 1,3");
    expect(free("en", false, true).text).toContain(
      "Reply /answer followed by your answer.",
    );
    expect(single("zh", false, true).text).toContain("回复 /answer 2");
    expect(single("en", false, true).buttons).toEqual([]);
  });

  /** Ann writes, an agent asks her a question, and what she types back. */
  async function asked(
    options: { title: string }[] = [{ title: "red" }, { title: "blue" }],
  ) {
    const { models } = scriptedModels((request) =>
      request.lastRole === "toolResult"
        ? say(`Chose: ${request.last}`)
        : call("ask_user", { question: "Which colour?", options }, "q-1"),
    );
    const t = await setup(gateway(), {}, { models });
    await t.withMembers(["Ada"]);
    t.gw.push(dm(1, ANN, "paint it"));
    await t.channels.tick();
    await until(() => t.gw.sent().length === 1);
    let next = 2;
    const type = async (text: string, from = ANN) => {
      const before = t.gw.sent().length;
      t.gw.push(dm(next++, from, text));
      await t.channels.tick();
      await until(() => t.gw.sent().length > before);
    };
    return { t, type };
  }

  it("answers for the run that waits, and the run goes on with it", async () => {
    const { t, type } = await asked();
    expect(t.gw.sent()[0]!.text).toContain("Reply /answer 2");
    await type("/answer 2");
    await until(() => t.gw.sent().length === 3);
    const texts = t.gw.sent().map((sent) => sent.text);
    expect(texts).toContain("Answered: blue");
    expect(texts.find((text) => text.startsWith("Chose:"))).toContain("blue");
    expect(t.gw.sent().every((sent) => sent.to === ANN)).toBe(true);
  });

  it("says the question is gone once it is answered, and tells the answer in the channel's language", async () => {
    const { t, type } = await asked();
    await type("/answer blue");
    await until(() => t.gw.sent().length === 3);
    await type("/answer red");
    expect(t.gw.sent().at(-1)!.text).toBe(
      "That question is not waiting for an answer any more",
    );
  });

  it("does nothing for a sender who is not listed", async () => {
    const { t, type } = await asked();
    const before = t.gw.sent().length;
    t.gw.push(dm(40, BO, "/answer 2"));
    await t.channels.tick();
    await pause();
    expect(t.gw.sent()).toHaveLength(before);
    expect(t.view(t.channels.list()[0]!.id).droppedCount).toBe(1);
    // The question still waits: the listed sender answers it.
    await type("/answer 1");
    expect(t.gw.sent().map((sent) => sent.text)).toContain("Answered: red");
  });

  it("repeats the question, with the way to answer, on /pending", async () => {
    const { t, type } = await asked();
    await type("/pending");
    expect(t.gw.sent().at(-1)!.text).toBe(t.gw.sent()[0]!.text);
  });

  it("lists /answer in /help", async () => {
    const { t, type } = await asked();
    await type("/help");
    expect(t.gw.sent().at(-1)!.text).toMatch(
      /\/answer - Answer an agent's question/,
    );
  });
});

describe("sending a file", () => {
  const MB = 1024 * 1024;
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
    "base64",
  );
  const PDF = Buffer.from("%PDF-1.4 a file that is not a picture, 40 bytes");
  const padded = (size: number) => Math.ceil((size + 1) / 16) * 16;

  /** A turn in which the agent sends these files in turn; the tool results it saw are kept. */
  async function turn(
    files: Record<string, Uint8Array>,
    calls: Record<string, unknown>[],
    gw = gateway(),
  ) {
    const results: string[] = [];
    let next = 0;
    const { models } = scriptedModels((request) => {
      if (request.lastRole === "toolResult") results.push(request.last);
      return next < calls.length
        ? call("send_file", calls[next++]!)
        : say("ok");
    });
    const t = await setup(gw, {}, { models });
    const dir = await tempDir("eta-project-");
    for (const [name, bytes] of Object.entries(files))
      await writeFile(join(dir, name), bytes);
    const project = await t.w.project({ path: dir });
    const ada = await t.w.agent("Ada");
    const group = await t.w.group(project.id, [ada.id], "login");
    await t.w.watch(group.id);
    const channel = await t.add({ target: { kind: "group", id: group.id } });
    await t.channels.tick();
    return { t, results, group, channel };
  }
  const start = async (t: Awaited<ReturnType<typeof setup>>, id = 1) => {
    t.gw.push(dm(id, ANN, "send me the file"));
    await t.channels.tick();
  };
  /** What the CDN got, taken back to the file with the key `getuploadurl` was given. */
  const decrypted = (t: Awaited<ReturnType<typeof setup>>) => {
    const key = Buffer.from(t.gw.of("getuploadurl")[0]!.body.aeskey, "hex");
    const decipher = createDecipheriv("aes-128-ecb", key, null);
    return Buffer.concat([
      decipher.update(t.gw.of("upload")[0]!.raw!),
      decipher.final(),
    ]);
  };

  it("sends a picture the way the official client does: the upload address, the ciphertext to the CDN, then the caption and an image item", async () => {
    const { t, results, channel } = await turn({ "chart.png": PNG }, [
      { path: "chart.png", caption: "the chart" },
    ]);
    await start(t);
    await until(() => t.gw.of("sendmessage").length === 3);
    expect(t.gw.flow()).toEqual([
      "getuploadurl",
      "upload",
      "sendmessage",
      "sendmessage",
      "sendmessage",
    ]);
    const [ask] = t.gw.of("getuploadurl");
    expect(ask!.url).toBe(`${BASE}/ilink/bot/getuploadurl`);
    expect(ask!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(ask!.body).toMatchObject({
      media_type: 1,
      to_user_id: ANN,
      rawsize: PNG.length,
      rawfilemd5: createHash("md5").update(PNG).digest("hex"),
      filesize: padded(PNG.length),
      no_need_thumb: true,
      base_info: { channel_version: "2.4.6" },
    });
    expect(ask!.body.filekey).toMatch(/^[0-9a-f]{32}$/);
    expect(ask!.body.aeskey).toMatch(/^[0-9a-f]{32}$/);
    expect(ask!.body.thumb_rawsize).toBeUndefined();

    // The CDN gets the address the gateway gave, the ciphertext, and not the token.
    const [up] = t.gw.of("upload");
    expect(up!.url).toBe(
      `${CDN}/upload?encrypted_query_param=${SIGNATURE}&filekey=${ask!.body.filekey}`,
    );
    expect(up!.headers).toEqual({ "Content-Type": "application/octet-stream" });
    expect(up!.raw!.length).toBe(padded(PNG.length));
    expect(Buffer.from(up!.raw!).equals(PNG)).toBe(false);
    expect(decrypted(t).equals(PNG)).toBe(true);

    const [caption, image] = t.gw.items();
    expect(caption).toEqual({ type: 1, text_item: { text: "the chart" } });
    expect(image).toEqual({
      type: 2,
      image_item: {
        media: {
          encrypt_query_param: "download-ref-1",
          // The base64 of the key's hex text, as the official client writes it.
          aes_key: Buffer.from(ask!.body.aeskey).toString("base64"),
          encrypt_type: 1,
        },
        mid_size: padded(PNG.length),
      },
    });
    for (const sent of t.gw.of("sendmessage").slice(0, 2))
      expect(sent.body.msg).toMatchObject({
        from_user_id: "",
        to_user_id: ANN,
        message_type: 2,
        message_state: 2,
        context_token: "ctx-1",
      });
    expect(t.gw.sent()[2]!.text).toBe("ok");
    expect(results[0]).toContain(
      "Also sent to the sender's direct chat on WeChat",
    );
    expect(t.view(channel.id).lastError).toBeNull();
  });

  it("sends anything else as a file item, with its name and its length, and no caption message when there is none", async () => {
    const { t } = await turn({ "report.pdf": PDF }, [{ path: "report.pdf" }]);
    await start(t);
    await until(() => t.gw.of("sendmessage").length === 2);
    expect(t.gw.flow()).toEqual([
      "getuploadurl",
      "upload",
      "sendmessage",
      "sendmessage",
    ]);
    expect(t.gw.of("getuploadurl")[0]!.body).toMatchObject({
      media_type: 3,
      rawsize: PDF.length,
      filesize: padded(PDF.length),
    });
    expect(decrypted(t).equals(PDF)).toBe(true);
    expect(t.gw.items()[0]).toEqual({
      type: 4,
      file_item: {
        media: {
          encrypt_query_param: "download-ref-1",
          aes_key: Buffer.from(
            t.gw.of("getuploadurl")[0]!.body.aeskey,
          ).toString("base64"),
          encrypt_type: 1,
        },
        file_name: "report.pdf",
        len: String(PDF.length),
      },
    });
    expect(t.gw.sent()[1]!.text).toBe("ok");
  });

  it("uploads to the default CDN with the upload_param when the gateway gives no whole address", async () => {
    const gw = gateway();
    gw.state.upload = "param";
    const { t } = await turn(
      { "report.pdf": PDF },
      [{ path: "report.pdf" }],
      gw,
    );
    await start(t);
    await until(() => t.gw.of("sendmessage").length === 2);
    const filekey = t.gw.of("getuploadurl")[0]!.body.filekey;
    expect(t.gw.of("upload")[0]!.url).toBe(
      `${CDN}/upload?encrypted_query_param=up-param-1&filekey=${filekey}`,
    );
  });

  it("sends a second file after the first, in the order the agent sent them", async () => {
    const { t } = await turn({ "chart.png": PNG, "report.pdf": PDF }, [
      { path: "chart.png" },
      { path: "report.pdf" },
    ]);
    await start(t);
    await until(() => t.gw.of("sendmessage").length === 3);
    expect(t.gw.items().map((item) => item.type)).toEqual([2, 4, 1]);
  });

  it("refuses a file over 100 MB in the adapter, before any request", async () => {
    const requests: string[] = [];
    const reply = (body: unknown) => ({
      status: 200,
      text: JSON.stringify(body),
      bytes: new Uint8Array(),
      headers: new Headers(),
    });
    const session = await createWeixinAdapter().open({
      token: TOKEN,
      baseUrl: BASE,
      cursor: "buf-0",
      warn: () => undefined,
      http: async (url) => {
        requests.push(url);
        return reply({
          ret: 0,
          msgs: [dm(1, ANN, "hi")],
          get_updates_buf: "buf-1",
        });
      },
    });
    await session.poll("buf-0");
    const before = requests.length;
    await expect(
      session.sendFile!(
        ANN,
        {
          name: "big.bin",
          contentType: "application/octet-stream",
          bytes: new Uint8Array(100 * MB + 1),
        },
        "",
      ),
    ).rejects.toThrow(/101 MB is over the 100 MB/);
    expect(requests.length).toBe(before);
  });

  it("sends nothing for a sender who has not written since eta started, and says why", async () => {
    const t = await setup();
    const { agents, group, channel } = await t.withMembers(["Ada"]);
    void agents;
    const outcome = await t.channels.sendFile(
      { kind: "group", id: group.id },
      { channelId: channel.id, senderId: ANN },
      { name: "a.txt", contentType: "text/plain", bytes: new Uint8Array(3) },
      "",
    );
    expect(outcome).toMatchObject({ sent: false, failed: true });
    expect(t.view(channel.id).lastError).toMatch(/no context_token/);
    expect(t.gw.flow()).toEqual([]);
  });

  /** A sender who has written, answered once, and a file sent to them by the service directly (a later good send would clear the error). */
  async function direct(gw = gateway()) {
    const { models } = scriptedModels(() => say("ok"));
    const t = await setup(gw, {}, { models });
    const { group, channel } = await t.withMembers(["Ada"]);
    t.gw.push(dm(1, ANN, "hi"));
    await t.channels.tick();
    await until(() => t.gw.sent().length === 1);
    const before = t.gw.flow().length;
    const send = (caption = "") =>
      t.channels.sendFile(
        { kind: "group", id: group.id },
        { channelId: channel.id, senderId: ANN },
        { name: "report.pdf", contentType: "application/pdf", bytes: PDF },
        caption,
      );
    /** The requests the file made. */
    const flow = () => t.gw.flow().slice(before);
    return { t, channel, send, flow };
  }
  /** The error the channel shows and the outcome the agent is told: neither holds the token or a signed address. */
  const clean = (texts: string[]) => {
    for (const text of texts) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(SIGNATURE);
    }
  };

  it("keeps a CDN refusal as the channel's error, with no token and no signed address, and sends no message", async () => {
    const { t, channel, send, flow } = await direct();
    t.gw.fail.set("upload", () => new Response("no", { status: 403 }));
    const outcome = await send("the report");
    expect(outcome).toMatchObject({ sent: false, failed: true });
    expect(flow()).toEqual(["getuploadurl", "upload"]);
    const view = t.view(channel.id);
    expect(view.status).toBe("connected");
    expect(view.lastError).toMatch(
      /File not sent.*CDN refused the upload \(HTTP 403\)/,
    );
    clean([view.lastError!, JSON.stringify(outcome), t.warnings.join("\n")]);
  });

  it("tries a failing CDN three times, and an address in the error is not repeated", async () => {
    const { t, channel, send } = await direct();
    t.gw.fail.set(
      "upload",
      () => new Error(`connect ECONNRESET ${CDN}/upload?x=${SIGNATURE}`),
    );
    const outcome = await send();
    expect(t.gw.of("upload")).toHaveLength(3);
    expect(t.view(channel.id).lastError).toMatch(/failed after 3 tries/);
    clean([
      t.view(channel.id).lastError!,
      JSON.stringify(outcome),
      t.warnings.join("\n"),
    ]);
  });

  it("tries a CDN that answers 500 three times, then reports it", async () => {
    const { t, channel, send, flow } = await direct();
    t.gw.fail.set("upload", () => new Response("", { status: 500 }));
    await send();
    expect(t.gw.of("upload")).toHaveLength(3);
    expect(flow()).toEqual(["getuploadurl", "upload", "upload", "upload"]);
    expect(t.view(channel.id).lastError).toMatch(
      /failed after 3 tries: HTTP 500/,
    );
  });

  it("does not upload to an address that is not https under weixin.qq.com, and does not repeat it", async () => {
    const gw = gateway();
    gw.state.uploadUrl = `https://evil.example.com/upload?sig=${SIGNATURE}`;
    const { t, channel, send } = await direct(gw);
    const outcome = await send();
    expect(t.gw.of("upload")).toEqual([]);
    const error = t.view(channel.id).lastError!;
    expect(error).toMatch(/not https under weixin\.qq\.com/);
    expect(error).not.toContain("evil.example.com");
    clean([error, JSON.stringify(outcome), t.warnings.join("\n")]);
  });

  it("keeps a refusal of getuploadurl as the channel's error and uploads nothing", async () => {
    const { t, channel, send } = await direct();
    t.gw.fail.set("getuploadurl", () =>
      json({ ret: 1, errmsg: `quota used up for ${TOKEN}` }),
    );
    const outcome = await send();
    expect(outcome).toMatchObject({ sent: false, failed: true });
    expect(t.gw.of("upload")).toEqual([]);
    expect(t.view(channel.id).lastError).toMatch(/getuploadurl failed/);
    expect(t.view(channel.id).lastError).not.toContain(TOKEN);
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
  });

  it("sends nothing to WeChat for a turn the user started in eta: the file is only in the conversation", async () => {
    const { t, results, group } = await turn({ "chart.png": PNG }, [
      { path: "chart.png" },
    ]);
    const typed = await t.w.send(group.id, "typed in eta");
    await t.w.settled(group.id, typed.replies[0]!.id);
    await until(
      () =>
        t.w
          .rows(group.id)
          .filter((row) => row.author === "agent" && row.data.attachments)
          .length === 1,
    );
    expect(results[0]).toContain("Not sent to a chat app");
    expect(t.gw.flow()).toEqual([]);
  });
});

describe("talking back", () => {
  it("answers /help as text that says to type the commands, in the channel's language, and writes nothing", async () => {
    const t = await setup();
    const channel = await t.add();
    await t.channels.tick();
    t.gw.push(
      dm(1, ANN, "/help"),
      dm(2, ANN, "/start"),
      dm(3, ANN, "/nope now"),
    );
    await t.channels.tick();
    const sent = t.gw.sent();
    expect(sent).toHaveLength(3);
    for (const message of sent) {
      expect(message.to).toBe(ANN);
      expect(message.text).toContain("no command menu");
      expect(message.text).toContain("/help - ");
      expect(message.text).toContain("/pending - ");
    }
    expect(sent[2]!.text).toContain("There is no command /nope.");
    expect(t.w.rows(t.conversationId)).toEqual([]);
    expect(t.view(channel.id)).toMatchObject({
      status: "connected",
      lastMessageAt: null,
    });
    // No command menu to set: WeChat has none.
    expect(t.gw.calls.map((c) => c.endpoint)).not.toContain("setcommands");

    await t.call("update", { channelId: channel.id, language: "zh" });
    await t.channels.tick();
    t.gw.push(dm(4, ANN, "/help"));
    await t.channels.tick();
    expect(t.gw.sent().at(-1)!.text).toContain("没有命令菜单");
  });

  it("drops /help from a sender who is not listed: no reply, counted", async () => {
    const t = await setup();
    const channel = await t.add();
    await t.channels.tick();
    t.gw.push(dm(1, BO, "/help"));
    await t.channels.tick();
    expect(t.gw.sent()).toEqual([]);
    expect(t.view(channel.id).droppedCount).toBe(1);
  });

  it("offers a task draft as words with its code and the commands that decide it, with no buttons, and /pending offers it again", async () => {
    const t = await setup();
    const { agents, group } = await t.withMembers(["Ada"]);
    t.gw.push(dm(1, ANN, "/pending"));
    await t.channels.tick();
    expect(t.gw.sent().map((sent) => sent.text)).toEqual([
      "Nothing is waiting for you.",
    ]);

    const row = t.w.host.product.board.draft({
      conversationId: group.id,
      agentId: agents[0]!.id,
      draft: {
        title: "Fix login",
        goal: "Users can sign in again",
        acceptance: "The sign-in test passes",
        workspace: "local",
      },
    });
    await until(() => t.gw.sent().length === 2);
    const offered = t.gw.sent()[1]!;
    expect(offered.to).toBe(ANN);
    expect(offered.text).toContain("Fix login");
    expect(offered.text).toContain("/accept ");
    expect(offered.text).toContain("open it in eta");
    expect(offered.text).not.toMatch(/button|press|tap/i);
    // The body of the request has no buttons: WeChat takes text only.
    expect(JSON.stringify(t.gw.of("sendmessage")[1]!.body)).not.toContain(
      row.id,
    );

    t.gw.push(dm(2, ANN, "/pending"));
    await t.channels.tick();
    expect(t.gw.sent()[2]!.text).toBe(offered.text);
  });

  it("offers an agent's question as words with numbered options and how to answer, not as buttons", async () => {
    const { models } = scriptedModels((request) =>
      request.lastRole === "toolResult"
        ? say("done")
        : call(
            "ask_user",
            {
              question: "Which colour?",
              options: [{ title: "red" }, { title: "blue" }],
            },
            "q-1",
          ),
    );
    const t = await setup(gateway(), {}, { models });
    await t.withMembers(["Ada"]);
    // WeChat can only be answered after the sender wrote: the question goes to the one who did.
    t.gw.push(dm(1, ANN, "paint it"));
    await t.channels.tick();
    await until(() => t.gw.sent().length === 1);
    expect(t.gw.sent()[0]!.to).toBe(ANN);
    expect(t.gw.sent()[0]!.text).toContain("Which colour?");
    expect(t.gw.sent()[0]!.text).toContain("1. red");
    expect(t.gw.sent()[0]!.text).toContain("2. blue");
    expect(t.gw.sent()[0]!.text).toContain("Reply /answer 2");
    expect(t.gw.sent()[0]!.text).not.toContain("Answer it in eta.");
    expect(JSON.stringify(t.gw.of("sendmessage")[0]!.body)).not.toContain("q:");
  });

  it("writes /to_<name> words into the group for that member, who answers, and the steward does not", async () => {
    const { models, requests } = scriptedModels((request) =>
      say(`${request.agent} here`),
    );
    const t = await setup(gateway(), {}, { models });
    const { agents, group } = await t.withMembers(["Ada", "Forge"]);
    t.gw.push(dm(1, ANN, "/to_forge fix the login"));
    await t.channels.tick();
    await until(() => t.external(group.id).length === 1);
    const [row] = t.external(group.id);
    expect(row!.text).toBe(
      [`> weixin · account My WeChat · from ${ANN}`, "", "fix the login"].join(
        "\n",
      ),
    );
    expect(row!.mentions).toEqual([agents[1]!.id]);
    await until(() => t.gw.sent().length === 1);
    expect(t.gw.sent()[0]!.text).toBe("Forge：\nForge here");
    await pause();
    expect(new Set(requests.map((request) => request.agent))).toEqual(
      new Set(["Forge"]),
    );

    // Said without a name, a member that is not there, and no words.
    t.gw.push(dm(2, ANN, "/to_nobody hi"), dm(3, ANN, "/to_forge"));
    await t.channels.tick();
    await until(() => t.gw.sent().length === 3);
    expect(t.gw.sent()[1]!.text).toContain("no longer in the group");
    expect(t.gw.sent()[2]!.text).toContain("Usage: /to_forge");
  });

  it("lists the member commands in /help", async () => {
    const t = await setup();
    await t.withMembers(["Ada", "Forge"]);
    t.gw.push(dm(1, ANN, "/help"));
    await t.channels.tick();
    expect(t.gw.sent()[0]!.text).toMatch(/\/to_forge - Send to Forge/);
  });
});

describe("deciding what Captain proposes by command", () => {
  const captain = (t: Awaited<ReturnType<typeof setup>>) =>
    t.w.host.product.captain;
  const routineIn = (
    t: Awaited<ReturnType<typeof setup>>,
    conversationId: string,
    name = "Monday digest",
  ) =>
    captain(t).proposals.propose(
      captain(t).propose.routine,
      {
        name,
        brief: "Read the weekly tasks and report what moved.",
        schedule: { kind: "weekly", days: [1], time: "09:00" },
        timezone: "Asia/Shanghai",
      },
      conversationId,
    );
  const agentIn = (
    t: Awaited<ReturnType<typeof setup>>,
    conversationId: string,
    name = "Scout",
  ) =>
    captain(t).proposals.propose(
      captain(t).propose.agent,
      {
        name,
        purpose: "Watch the repository and say what changed.",
        instructions: "Watch the repository and report what changed each day.",
        persona: "Executor",
        model: "openai:gpt-5",
      },
      conversationId,
    );
  const groupIn = async (
    t: Awaited<ReturnType<typeof setup>>,
    conversationId: string,
    memberIds: string[],
    name = "Clone",
  ) =>
    captain(t).proposals.propose(
      captain(t).propose.group,
      { name, path: await tempDir(), memberIds, goal: "Make the clone work" },
      conversationId,
    );
  const routines = (t: Awaited<ReturnType<typeof setup>>) =>
    t.w.host.product.routines.store.list();
  const statusOf = (t: Awaited<ReturnType<typeof setup>>, id: string) =>
    t.w.host.db
      .query<{ status: string; error: string | null }, [string]>(
        "SELECT status, error FROM captain_operation WHERE id = ?",
      )
      .get(id)!;

  const taskCount = (t: Awaited<ReturnType<typeof setup>>) =>
    t.w.host.db
      .query<{ n: number }, []>("SELECT COUNT(*) AS n FROM task")
      .get()!.n;
  /** A token for ANN (she wrote once), and a way to say a line as her and read what came back. */
  async function talking(t: Awaited<ReturnType<typeof setup>>) {
    let next = 1;
    const say = async (text: string) => {
      const before = t.gw.sent().length;
      t.gw.push(dm(next++, ANN, text));
      await t.channels.tick();
      await until(() => t.gw.sent().length === before + 1);
      return t.gw.sent().at(-1)!.text;
    };
    await say("/pending");
    const heard = async (count: number) =>
      await until(() => t.gw.sent().length === count);
    return { say, heard };
  }
  const codeIn = (text: string) =>
    /\/accept ([0-9a-f]+) to create it/.exec(text)![1]!;

  it("offers a proposal as words with its code and the two commands, and makes nothing", async () => {
    const t = await setup();
    await t.add();
    await t.channels.tick();
    const { heard } = await talking(t);
    const ada = await t.w.agent("Ada");
    await routineIn(t, t.conversationId);
    await heard(2);
    await agentIn(t, t.conversationId);
    await heard(3);
    await groupIn(t, t.conversationId, [ada.id]);
    await heard(4);
    const [, routine, agent, group] = t.gw.sent().map((sent) => sent.text);
    expect(routine).toContain("Captain proposes: a new routine.");
    expect(routine).toContain("Monday digest");
    expect(routine).toContain("When: every Mon at 09:00");
    expect(agent).toContain("Captain proposes: a new agent.");
    expect(agent).toContain("Model: openai:gpt-5");
    expect(group).toContain("Captain proposes: a new group.");
    expect(group).toContain("Members: Ada");
    for (const text of [routine!, agent!, group!]) {
      const code = codeIn(text);
      expect(text).toContain(
        `Reply /accept ${code} to create it or /discard ${code} to reject it. To see all of it first, open it in eta.`,
      );
    }
    expect(routines(t)).toEqual([]);
  });

  it("makes the one proposal that waits when /accept has no code, once", async () => {
    const t = await setup();
    await t.add();
    await t.channels.tick();
    const { say, heard } = await talking(t);
    const { operation } = await routineIn(t, t.conversationId);
    await heard(2);
    expect(await say("/accept")).toBe("Created a new routine: Monday digest");
    expect(routines(t).map((routine) => routine.name)).toEqual([
      "Monday digest",
    ]);
    expect(statusOf(t, operation.id).status).toBe("applied");
    expect(await say("/accept")).toBe("Nothing is waiting for you.");
    expect(routines(t)).toHaveLength(1);
  });

  it("rejects it on /discard, and a code names it", async () => {
    const t = await setup();
    await t.add();
    await t.channels.tick();
    const { say, heard } = await talking(t);
    const { operation } = await routineIn(t, t.conversationId);
    await heard(2);
    const code = codeIn(t.gw.sent().at(-1)!.text);
    expect(await say(`/discard ${code}`)).toBe("Rejected, nothing was created");
    expect(statusOf(t, operation.id).status).toBe("rejected");
    expect(routines(t)).toEqual([]);
  });

  it("does not choose between a draft and a proposal: it lists them with their types and codes, and a code decides only its own", async () => {
    const t = await setup();
    const { agents, group } = await t.withMembers(["Ada"]);
    const { say, heard } = await talking(t);
    t.w.host.product.board.draft({
      conversationId: group.id,
      agentId: agents[0]!.id,
      draft: {
        title: "Fix login",
        goal: "g",
        acceptance: "a",
        workspace: "local",
      },
    });
    await heard(2);
    const { operation } = await routineIn(t, group.id);
    await heard(3);
    const asked = await say("/accept");
    expect(asked).toContain(
      "Several things are waiting. Say which one, with its code:",
    );
    const draftCode = /\/accept ([0-9a-f]+) - Fix login/.exec(asked)![1]!;
    const proposalCode =
      /\/accept ([0-9a-f]+) - a new routine: Monday digest/.exec(asked)![1]!;
    expect(draftCode).not.toBe(proposalCode);
    expect(routines(t)).toEqual([]);
    expect(taskCount(t)).toBe(0);

    expect(await say(`/accept ${proposalCode}`)).toBe(
      "Created a new routine: Monday digest",
    );
    expect(statusOf(t, operation.id).status).toBe("applied");
    expect(taskCount(t)).toBe(0);
    // The draft still waits, and what is left is the one, so no code is needed.
    expect(await say("/discard")).toBe("Discarded, no task was made");
    expect(routines(t)).toHaveLength(1);
  });

  it("names a code of fewer than four characters as nothing", async () => {
    const t = await setup();
    await t.add();
    await t.channels.tick();
    const { say, heard } = await talking(t);
    const { operation } = await routineIn(t, t.conversationId);
    await heard(2);
    const code = codeIn(t.gw.sent().at(-1)!.text);
    expect(await say(`/accept ${code.slice(0, 2)}`)).toBe(
      "That draft is not here any more",
    );
    expect(statusOf(t, operation.id).status).toBe("pending");
  });

  it("tells the reason, as the host has it, when it was confirmed but could not be made", async () => {
    const t = await setup();
    await t.add();
    await t.channels.tick();
    const { say, heard } = await talking(t);
    const { operation } = await agentIn(t, t.conversationId, "Scout");
    await heard(2);
    await t.w.agent("Scout");
    const told = await say("/accept");
    const failed = statusOf(t, operation.id);
    expect(failed.status).toBe("failed");
    expect(told).toBe(
      `Confirmed, but it could not be created: ${failed.error}`,
    );
  });

  it("lists what waits in /pending, with the same code", async () => {
    const t = await setup();
    await t.add();
    await t.channels.tick();
    const { say, heard } = await talking(t);
    await routineIn(t, t.conversationId);
    await heard(2);
    const offered = t.gw.sent().at(-1)!.text;
    expect(await say("/pending")).toBe(offered);
  });

  it("says it is not waiting any more when it was decided in eta first", async () => {
    const t = await setup();
    await t.add();
    await t.channels.tick();
    const { say, heard } = await talking(t);
    const { operation } = await routineIn(t, t.conversationId);
    await heard(2);
    const code = codeIn(t.gw.sent().at(-1)!.text);
    await t.w.client.call("captain", "decideOperation", {
      operationId: operation.id,
      decision: "approve",
    });
    expect(await say(`/accept ${code}`)).toBe(
      "That draft is not here any more",
    );
    expect(await say("/accept")).toBe("Nothing is waiting for you.");
    expect(routines(t)).toHaveLength(1);
  });

  it("speaks the channel's language, and /help says /accept and /discard cover proposals", async () => {
    const t = await setup();
    await t.add();
    await t.channels.tick();
    const { say, heard } = await talking(t);
    const help = await say("/help");
    expect(help).toMatch(
      /\/accept - Accept a task draft or a Captain proposal/,
    );
    expect(help).toMatch(
      /\/discard - Discard a task draft or reject a Captain proposal/,
    );
    await t.call("update", {
      channelId: t.channels.list()[0]!.id,
      language: "zh",
    });
    await t.channels.tick();
    await routineIn(t, t.conversationId);
    await heard(3);
    expect(t.gw.sent().at(-1)!.text).toContain(
      "Captain 提议:新建定时任务,等你决定",
    );
    expect(await say("/accept")).toBe("已创建:新建定时任务 Monday digest");
  });
});

/** A Telegram bot behind the Bot API's address: reads the updates it was given, and keeps what it sent. */
function bot(token = "123456:TG-token_abc") {
  const updates: { update_id: number; message: unknown }[] = [];
  const said: { chat_id: number; text: string }[] = [];
  return {
    updates,
    said,
    token,
    fetch: (async (url, init) => {
      const method = /\/bot[^/]+\/(\w+)$/.exec(url)![1]!;
      const params = JSON.parse(
        typeof init.body === "string" ? init.body : "{}",
      ) as Record<string, any>;
      const ok = (result: unknown) =>
        new Response(JSON.stringify({ ok: true, result }), { status: 200 });
      if (method === "getMe") return ok({ id: 999, is_bot: true });
      if (method === "getUpdates")
        return ok(
          updates.filter(
            (update) => update.update_id >= Number(params.offset ?? 0),
          ),
        );
      if (method === "sendMessage") {
        said.push({ chat_id: params.chat_id, text: params.text });
        return ok({ message_id: said.length });
      }
      return ok(true);
    }) as ChannelFetch,
  };
}

describe("mirroring a conversation between a Telegram bot and WeChat", () => {
  /** A group with one WeChat channel and one Telegram channel writing into it, both with mirror on. */
  async function both(options: { telegramMirror?: boolean } = {}) {
    const tg = bot();
    const gw = gateway();
    const { models } = scriptedModels(() => say("on it"));
    const joined = {
      ...gw,
      fetch: ((url: string, init: never) =>
        url.startsWith("https://api.telegram.org")
          ? tg.fetch(url, init)
          : gw.fetch(url, init)) as ChannelFetch,
    };
    const t = await setup(joined, {}, { models });
    const { group } = await t.withMembers(["Ada"], { mirror: true });
    await t.call("add", {
      platform: "telegram",
      name: "TG",
      token: tg.token,
      allowedSenders: ["42", "43"],
      target: { kind: "group", id: group.id },
      mirror: options.telegramMirror ?? true,
      enabled: true,
    });
    await t.channels.tick();
    return { t, tg, gw, group };
  }
  const tgText = (id: number, from: number, text: string) => ({
    update_id: id,
    message: {
      from: { id: from, is_bot: false, first_name: "Tom" },
      chat: { type: "private" },
      text,
    },
  });

  /** The WeChat sender writes once, so the gateway has a `context_token` to answer on; waits for the quiet. */
  async function primed(options: { telegramMirror?: boolean } = {}) {
    const all = await both(options);
    all.gw.push(dm(1, ANN, "hello"));
    await all.t.channels.tick();
    await until(() => all.gw.sent().length === 1);
    await pause();
    return all;
  }
  const texts = (items: { text: string }[]) => items.map((item) => item.text);

  it("sends the user's words from eta to the WeChat sender and to the Telegram senders, each under the line that says they are from eta", async () => {
    const { t, tg, gw, group } = await primed();
    const [wx, tgs] = [gw.sent().length, tg.said.length];
    const typed = await t.w.send(group.id, "typed in eta");
    await t.w.settled(group.id, typed.replies[0]!.id);
    await until(
      () => gw.sent().length === wx + 2 && tg.said.length === tgs + 4,
    );
    await pause();
    expect(gw.sent()).toHaveLength(wx + 2);
    expect(tg.said).toHaveLength(tgs + 4);
    expect(texts(gw.sent().slice(wx)).sort()).toEqual(
      ["You (eta):\ntyped in eta", "on it"].sort(),
    );
    expect(gw.sent().every((sent) => sent.to === ANN)).toBe(true);
    for (const chat of [42, 43])
      expect(
        texts(
          tg.said.slice(tgs).filter((sent) => sent.chat_id === chat),
        ).sort(),
      ).toEqual(["You (eta):\ntyped in eta", "on it"].sort());
  });

  it("sends a Telegram sender's words to the WeChat sender under their name, and the WeChat sender's words to the Telegram senders, with no loop and no echo to the channel they came from", async () => {
    const { t, tg, gw, group } = await primed();
    const [wx, tgs] = [gw.sent().length, tg.said.length];
    tg.updates.push(tgText(1, 42, "hi from Telegram"));
    await t.channels.tick();
    await until(
      () => gw.sent().length === wx + 2 && tg.said.length === tgs + 2,
    );
    await pause();
    expect(gw.sent()).toHaveLength(wx + 2);
    expect(tg.said).toHaveLength(tgs + 2);
    const heardInWeChat = texts(gw.sent().slice(wx));
    expect(heardInWeChat).toContain("on it");
    expect(heardInWeChat.find((text) => text !== "on it")).toMatch(
      /^.+ \(Telegram\):\nhi from Telegram$/,
    );
    expect(texts(tg.said.slice(tgs))).toEqual(["on it", "on it"]);

    const [wx2, tgs2] = [gw.sent().length, tg.said.length];
    gw.push(dm(10, ANN, "hi from WeChat"));
    await t.channels.tick();
    await until(
      () => gw.sent().length === wx2 + 1 && tg.said.length === tgs2 + 4,
    );
    await pause();
    expect(gw.sent()).toHaveLength(wx2 + 1);
    expect(tg.said).toHaveLength(tgs2 + 4);
    expect(JSON.stringify(gw.sent().slice(wx2))).not.toContain(
      "hi from WeChat",
    );
    for (const chat of [42, 43])
      expect(
        texts(
          tg.said.slice(tgs2).filter((sent) => sent.chat_id === chat),
        ).filter((text) => /\(WeChat\):\nhi from WeChat$/.test(text)),
      ).toHaveLength(1);
    expect(
      t.w.rows(group.id).filter((row) => row.data.channel !== undefined),
    ).toHaveLength(3);
  });

  it("sends nothing across when the channel that would receive has mirror off", async () => {
    const { t, tg, gw } = await primed({ telegramMirror: false });
    // The Telegram channel is off for mirroring: it got neither the WeChat words nor the mirrored reply.
    expect(tg.said).toEqual([]);
    await t.call("update", {
      channelId: t.channels.list().find((c) => c.platform === "weixin")!.id,
      mirror: false,
    });
    const wx = gw.sent().length;
    tg.updates.push(tgText(2, 42, "hi from Telegram"));
    await t.channels.tick();
    await until(() => tg.said.length === 1);
    await pause();
    expect(texts(tg.said)).toEqual(["on it"]);
    expect(gw.sent()).toHaveLength(wx);
  });
});

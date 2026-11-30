/**
 * The QR login of a WeChat channel, against a fake gateway (a `fetch` that answers `get_bot_qrcode` and
 * `get_qrcode_status` the way the official client's source says the real one does): no real WeChat account
 * has been used.
 *
 * - Every state of the gateway has its view: wait, scaned, need_verifycode (a right and a wrong code),
 *   scaned_but_redirect (the new host is checked), binded_redirect, expired and verify_code_blocked (a new
 *   QR code, three at most), confirmed (the credentials, once).
 * - A login ends on cancel, on the 8 minutes, and on every failure; after that the host asks nothing more.
 * - The QR code string and the token are in no error and no log; the token is only in `confirmed`.
 */
import type {
  ChannelArgs,
  ChannelResults,
  WeixinLoginView,
} from "@eta/client-contracts";
import type { ChannelFetch } from "../src/channels/service";
import { describe, expect, it } from "vitest";
import { until } from "./support/client";
import { world } from "./support/world";

const BOT_TOKEN = "wx-bot-token-SECRET-0123456789abcdef";
const QR = "QRSECRET";
const DEFAULT_BASE = "https://ilinkai.weixin.qq.com";
const USER = "ann@im.wechat";

type Answer =
  | Record<string, unknown>
  | Response
  | Error
  | ((signal: AbortSignal) => Promise<Response>);

interface Call {
  endpoint: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status });

/** A gateway that answers each status request with the next of the scripted answers, then `wait`. */
function gateway() {
  const calls: Call[] = [];
  const statuses: Answer[] = [];
  let made = 0;
  const state = { qrStatus: 200 };
  const gw = {
    calls,
    state,
    /** The next answers of `get_qrcode_status`. */
    script(...answers: Answer[]) {
      statuses.push(...answers);
    },
    qrcodes: () => made,
    of: (endpoint: string): Call[] =>
      calls.filter((sent) => sent.endpoint === endpoint),
    fetch: (async (url, init) => {
      const endpoint = new URL(url).pathname.split("/").at(-1)!;
      calls.push({
        endpoint,
        url,
        method: init.method,
        headers: init.headers,
        body: init.body as string | undefined,
      });
      if (endpoint === "get_bot_qrcode") {
        if (state.qrStatus !== 200) return json({}, state.qrStatus);
        made += 1;
        return json({
          qrcode: `${QR}${made}`,
          qrcode_img_content: `https://liteapp.weixin.qq.com/q/${made}`,
        });
      }
      const answer = statuses.shift() ?? { status: "wait" };
      if (answer instanceof Error) throw answer;
      if (answer instanceof Response) return answer;
      if (typeof answer === "function") return answer(init.signal);
      return json(answer);
    }) as ChannelFetch,
  };
  return gw;
}

type Gateway = ReturnType<typeof gateway>;

/** An answer the gateway holds until the client gives up, as the real one is held up to 35 s. */
const held =
  () =>
  (signal: AbortSignal): Promise<Response> =>
    new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      }),
    );

async function setup(gw: Gateway = gateway()) {
  const clock = { now: 1_000_000 };
  const warnings: string[] = [];
  const w = await world({
    warn: (message) => warnings.push(message),
    channels: {
      fetch: gw.fetch,
      timer: false,
      now: () => clock.now,
      weixinLoginPollMs: 50,
    },
  });
  const call = async <
    A extends "weixinLoginStart" | "weixinLoginStatus" | "weixinLoginCancel",
  >(
    action: A,
    args: ChannelArgs[A],
  ) => (await w.client.call("channels", action, args)) as ChannelResults[A];
  return {
    w,
    gw,
    clock,
    warnings,
    start: () => call("weixinLoginStart", {}),
    status: (sessionId: string, verifyCode?: string) =>
      call(
        "weixinLoginStatus",
        verifyCode === undefined ? { sessionId } : { sessionId, verifyCode },
      ),
    cancel: (sessionId: string) => call("weixinLoginCancel", { sessionId }),
  };
}

const confirmed = (extra: Record<string, unknown> = {}) => ({
  status: "confirmed",
  bot_token: BOT_TOKEN,
  ilink_bot_id: "bot@im.bot",
  ilink_user_id: USER,
  baseurl: "https://ilinkbot.weixin.qq.com/",
  ...extra,
});

describe("starting a WeChat login", () => {
  it("asks the default gateway for a QR code, the way the official client does, and hands back what to draw", async () => {
    const t = await setup();
    const view = await t.start();
    expect(view).toMatchObject({
      state: "wait",
      qrUrl: "https://liteapp.weixin.qq.com/q/1",
    });
    expect(view.sessionId).toEqual(expect.any(String));
    expect(JSON.stringify(view)).not.toContain(QR);
    const [sent] = t.gw.of("get_bot_qrcode");
    expect(sent).toMatchObject({
      url: `${DEFAULT_BASE}/ilink/bot/get_bot_qrcode?bot_type=3`,
      method: "POST",
    });
    expect(JSON.parse(sent!.body!)).toEqual({ local_token_list: [] });
    expect(sent!.headers).toMatchObject({
      "Content-Type": "application/json",
      AuthorizationType: "ilink_bot_token",
      "iLink-App-Id": "bot",
      "iLink-App-ClientVersion": "132102",
    });
    expect(sent!.headers["X-WECHAT-UIN"]).toMatch(/^[a-z0-9+/=]+$/i);
    // There is no bot token yet.
    expect(sent!.headers.Authorization).toBeUndefined();
  });

  it("fails the start when the gateway gives no QR code, with no login left behind", async () => {
    const t = await setup();
    t.gw.state.qrStatus = 500;
    await expect(t.start()).rejects.toThrow(
      /get_bot_qrcode failed \(HTTP 500\)/,
    );
    t.gw.state.qrStatus = 200;
    for (let i = 0; i < 4; i += 1) await t.start();
  });

  it("holds at most four logins at once, and a cancelled one makes room", async () => {
    const t = await setup();
    const open: WeixinLoginView[] = [];
    for (let i = 0; i < 4; i += 1) open.push(await t.start());
    await expect(t.start()).rejects.toThrow(/Too many/);
    expect(t.gw.of("get_bot_qrcode")).toHaveLength(4);
    await t.cancel(open[0]!.sessionId);
    await expect(t.start()).resolves.toMatchObject({ state: "wait" });
  });
});

describe("following a WeChat login", () => {
  it("asks the gateway for the status of the code with the app headers and no token", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    expect(await t.status(sessionId)).toMatchObject({
      sessionId,
      state: "wait",
      qrUrl: "https://liteapp.weixin.qq.com/q/1",
    });
    const [sent] = t.gw.of("get_qrcode_status");
    expect(sent).toMatchObject({
      url: `${DEFAULT_BASE}/ilink/bot/get_qrcode_status?qrcode=${QR}1`,
      method: "GET",
    });
    expect(sent!.headers).toMatchObject({
      "iLink-App-Id": "bot",
      "iLink-App-ClientVersion": "132102",
    });
    expect(sent!.headers.Authorization).toBeUndefined();
  });

  it("shows scanned, then hands over the credentials once, and the login is over", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script({ status: "scaned" }, confirmed());
    const scanned = await t.status(sessionId);
    expect(scanned.state).toBe("scanned");
    expect(JSON.stringify(scanned)).not.toContain(QR);
    expect(JSON.stringify(scanned)).not.toContain(BOT_TOKEN);

    const done = await t.status(sessionId);
    expect(done).toEqual({
      sessionId,
      state: "confirmed",
      botToken: BOT_TOKEN,
      baseUrl: "https://ilinkbot.weixin.qq.com",
      userId: USER,
    });
    const requests = t.gw.calls.length;
    await expect(t.status(sessionId)).rejects.toThrow(/No such WeChat login/);
    expect(t.gw.calls).toHaveLength(requests);
  });

  it("uses the default gateway when the login gives no address, and leaves the user id out when it gives none", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script(confirmed({ baseurl: undefined, ilink_user_id: undefined }));
    const done = await t.status(sessionId);
    expect(done.state).toBe("confirmed");
    expect(done.baseUrl).toBe(DEFAULT_BASE);
    expect(done).not.toHaveProperty("userId");
  });

  it("fails a confirmed login that gives no token or no bot id", async () => {
    const t = await setup();
    for (const answer of [
      confirmed({ bot_token: undefined }),
      confirmed({ ilink_bot_id: undefined }),
    ]) {
      const { sessionId } = await t.start();
      t.gw.script(answer);
      const failed = await t.status(sessionId);
      expect(failed).toMatchObject({ state: "failed", reason: "incomplete" });
      expect(JSON.stringify(failed)).not.toContain(BOT_TOKEN);
    }
  });

  it("refuses a gateway address outside weixin.qq.com in the confirmed answer, without handing the token over", async () => {
    const t = await setup();
    for (const baseurl of [
      "https://example.com",
      "http://ilinkbot.weixin.qq.com",
      "https://user:pw@ilinkbot.weixin.qq.com",
    ]) {
      const { sessionId } = await t.start();
      t.gw.script(confirmed({ baseurl }));
      const failed = await t.status(sessionId);
      expect(failed, baseurl).toMatchObject({
        state: "failed",
        reason: "host_rejected",
      });
      expect(JSON.stringify(failed)).not.toContain(BOT_TOKEN);
    }
  });

  it("counts a request the client deadline ends, and an HTTP error from the gateway, as waiting", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script(held(), new Response("bad gateway", { status: 502 }));
    expect(await t.status(sessionId)).toMatchObject({ state: "wait" });
    expect(await t.status(sessionId)).toMatchObject({ state: "wait" });
    // Still the same login: a later answer is read.
    t.gw.script(confirmed());
    expect((await t.status(sessionId)).state).toBe("confirmed");
  });

  it("fails on a network error, with the QR code and the token out of the message and the log", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script(
      new Error(
        `connect ECONNRESET ${DEFAULT_BASE}/ilink/bot/get_qrcode_status?qrcode=${QR}1`,
      ),
    );
    const failed = await t.status(sessionId);
    expect(failed).toMatchObject({ state: "failed", reason: "error" });
    expect(failed.message).toContain("ECONNRESET");
    expect(failed.message).not.toContain(QR);
    await expect(t.status(sessionId)).rejects.toThrow(/No such WeChat login/);
    expect(JSON.stringify(t.warnings)).not.toContain(QR);
    expect(JSON.stringify(t.warnings)).not.toContain(BOT_TOKEN);
  });

  it("fails on an answer that is not JSON", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script(new Response("<html>", { status: 200 }));
    expect(await t.status(sessionId)).toMatchObject({
      state: "failed",
      reason: "error",
      message: expect.stringMatching(/unreadable/),
    });
  });
});

describe("the verification code", () => {
  it("asks for a code, asks the gateway nothing until it has one, sends it, and says when the gateway did not take it", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script({ status: "need_verifycode" });
    expect(await t.status(sessionId)).toMatchObject({ state: "verify" });
    const asked = t.gw.of("get_qrcode_status").length;

    // Waiting for the code: another look at the login is not another request.
    expect(await t.status(sessionId)).toMatchObject({ state: "verify" });
    expect(t.gw.of("get_qrcode_status")).toHaveLength(asked);

    t.gw.script({ status: "need_verifycode" });
    const wrong = await t.status(sessionId, "111111");
    expect(wrong).toMatchObject({ state: "verify", wrongCode: true });
    expect(t.gw.of("get_qrcode_status").at(-1)!.url).toBe(
      `${DEFAULT_BASE}/ilink/bot/get_qrcode_status?qrcode=${QR}1&verify_code=111111`,
    );
    // The wrong code is not sent again.
    expect(await t.status(sessionId)).toMatchObject({ state: "verify" });
    expect(t.gw.of("get_qrcode_status")).toHaveLength(asked + 1);

    t.gw.script(confirmed());
    expect(await t.status(sessionId, " 222222 ")).toMatchObject({
      state: "confirmed",
      botToken: BOT_TOKEN,
    });
    expect(t.gw.of("get_qrcode_status").at(-1)!.url).toContain(
      "&verify_code=222222",
    );
  });

  it("gives a new QR code when the gateway blocks the code", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script(
      { status: "need_verifycode" },
      { status: "verify_code_blocked" },
    );
    await t.status(sessionId);
    const renewed = await t.status(sessionId, "000000");
    expect(renewed).toMatchObject({
      state: "wait",
      renewed: "blocked",
      qrUrl: "https://liteapp.weixin.qq.com/q/2",
    });
    expect(renewed).not.toHaveProperty("wrongCode");
    // The next request is for the new code, without the old verification code.
    await t.status(sessionId);
    expect(t.gw.of("get_qrcode_status").at(-1)!.url).toBe(
      `${DEFAULT_BASE}/ilink/bot/get_qrcode_status?qrcode=${QR}2`,
    );
  });
});

describe("the gateway moves or refuses the login", () => {
  it("follows a redirect to another WeChat host and asks it from then on", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script({
      status: "scaned_but_redirect",
      redirect_host: "szilink.weixin.qq.com",
    });
    expect((await t.status(sessionId)).state).toBe("scanned");
    await t.status(sessionId);
    expect(t.gw.of("get_qrcode_status").at(-1)!.url).toBe(
      `https://szilink.weixin.qq.com/ilink/bot/get_qrcode_status?qrcode=${QR}1`,
    );
  });

  it("refuses a redirect to a host that is not under weixin.qq.com, and asks it nothing", async () => {
    const t = await setup();
    for (const host of [
      "evil.example",
      "weixin.qq.com.evil.example",
      "evilweixin.qq.com",
      "user:pw@ilinkai.weixin.qq.com",
    ]) {
      const { sessionId } = await t.start();
      t.gw.script({ status: "scaned_but_redirect", redirect_host: host });
      expect(await t.status(sessionId), host).toMatchObject({
        state: "failed",
        reason: "host_rejected",
      });
    }
    expect(
      t.gw
        .of("get_qrcode_status")
        .every((sent) => sent.url.startsWith(DEFAULT_BASE)),
    ).toBe(true);
  });

  it("keeps the host when a redirect names none", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script({ status: "scaned_but_redirect" });
    expect((await t.status(sessionId)).state).toBe("scanned");
    await t.status(sessionId);
    expect(
      t.gw.of("get_qrcode_status").at(-1)!.url.startsWith(DEFAULT_BASE),
    ).toBe(true);
  });

  it("ends on an account that is already bound: no credentials, and a message that says so", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script({ status: "binded_redirect" });
    const failed = await t.status(sessionId);
    expect(failed).toMatchObject({
      sessionId,
      state: "failed",
      reason: "binded",
      message: expect.stringMatching(/already bound/),
    });
    await expect(t.status(sessionId)).rejects.toThrow(/No such WeChat login/);
  });
});

describe("a QR code that expires", () => {
  it("gives a new one when the gateway says it expired, and stops at the third", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script(
      { status: "expired" },
      { status: "expired" },
      { status: "expired" },
    );
    const second = await t.status(sessionId);
    expect(second).toMatchObject({
      state: "wait",
      renewed: "expired",
      qrUrl: "https://liteapp.weixin.qq.com/q/2",
    });
    const third = await t.status(sessionId);
    expect(third).toMatchObject({
      renewed: "expired",
      qrUrl: "https://liteapp.weixin.qq.com/q/3",
    });
    const failed = await t.status(sessionId);
    expect(failed).toMatchObject({ state: "failed", reason: "expired" });
    expect(t.gw.qrcodes()).toBe(3);
    await expect(t.status(sessionId)).rejects.toThrow(/No such WeChat login/);
  });

  it("gives a new one when five minutes pass, without asking the gateway about the old one", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.clock.now += 5 * 60_000;
    const renewed = await t.status(sessionId);
    expect(renewed).toMatchObject({ state: "wait", renewed: "expired" });
    expect(t.gw.of("get_qrcode_status")).toHaveLength(0);
    expect(t.gw.qrcodes()).toBe(2);
  });

  it("fails on a new QR code the gateway does not give", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script({ status: "expired" });
    t.gw.state.qrStatus = 500;
    expect(await t.status(sessionId)).toMatchObject({
      state: "failed",
      reason: "error",
      message: expect.stringMatching(/get_bot_qrcode failed/),
    });
  });
});

describe("the end of a login", () => {
  it("fails after eight minutes without asking the gateway", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.clock.now += 8 * 60_000;
    expect(await t.status(sessionId)).toMatchObject({
      state: "failed",
      reason: "timeout",
    });
    expect(t.gw.of("get_qrcode_status")).toHaveLength(0);
    await expect(t.status(sessionId)).rejects.toThrow(/No such WeChat login/);
  });

  it("asks nothing more after a cancel, and a cancel of a login that is gone is not an error", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    await t.cancel(sessionId);
    await expect(t.status(sessionId)).rejects.toThrow(/No such WeChat login/);
    expect(t.gw.of("get_qrcode_status")).toHaveLength(0);
    await expect(t.cancel(sessionId)).resolves.toEqual({});
    await expect(t.cancel("never-was")).resolves.toEqual({});
  });

  it("drops the answer of a request already out when the login is cancelled, token and all", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    let release!: (response: Response) => void;
    t.gw.script(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const pending = t.status(sessionId);
    await until(() => t.gw.of("get_qrcode_status").length === 1);
    await t.cancel(sessionId);
    // The gateway answers the 35 s request after the cancel with the credentials.
    release(json(confirmed()));
    const result = await pending;
    expect(result).toMatchObject({ state: "failed", reason: "cancelled" });
    expect(JSON.stringify(result)).not.toContain(BOT_TOKEN);
    expect(t.gw.of("get_qrcode_status")).toHaveLength(1);
    await expect(t.status(sessionId)).rejects.toThrow(/No such WeChat login/);
  });

  it("asks the gateway once for a login that two calls follow at the same time", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script(held());
    const [one, two] = await Promise.all([
      t.status(sessionId),
      t.status(sessionId),
    ]);
    expect(one).toEqual(two);
    expect(t.gw.of("get_qrcode_status")).toHaveLength(1);
  });

  it("closes the logins with the host: nothing is asked after it stops", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    await t.w.host.product.channels.stop();
    const before = t.gw.calls.length;
    await expect(t.status(sessionId)).rejects.toThrow();
    expect(t.gw.calls).toHaveLength(before);
  });
});

describe("what a login leaves behind", () => {
  it("has the QR code and the token in no log and in no database row", async () => {
    const t = await setup();
    const { sessionId } = await t.start();
    t.gw.script({ status: "scaned" }, confirmed());
    await t.status(sessionId);
    await t.status(sessionId);
    expect(JSON.stringify(t.warnings)).not.toContain(QR);
    expect(JSON.stringify(t.warnings)).not.toContain(BOT_TOKEN);
    expect(
      t.w.host.db.query("SELECT COUNT(*) AS n FROM channel").get(),
    ).toEqual({ n: 0 });
  });
});

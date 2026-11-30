/**
 * The network rules of the WeChat channel. `safeFetch` is replaced by a recorder, so the test sees what the
 * host hands the library: the gateway address the channel was saved with, the headers, the proxy of the
 * environment, and `web.privateNetwork` (closed by default, read again for each request once the user opens it).
 * The library's own address checks are not run here: they are the same ones Telegram's tests reach.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { world } from "./support/world";

const sent = vi.hoisted(() => ({
  calls: [] as { url: string; init: Record<string, any> }[],
  /** When set, every request is refused the way the library refuses a private address. */
  blocked: false,
}));

vi.mock("@searxng-js/sex-egress", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@searxng-js/sex-egress")>();
  return {
    ...original,
    safeFetch: async (url: string, init: Record<string, any>) => {
      sent.calls.push({ url, init });
      if (sent.blocked)
        throw new original.AppError("PRIVATE_NETWORK_BLOCKED", "blocked", {
          host: new URL(url).hostname,
          address: "10.0.0.1",
          reason: "private",
        });
      const endpoint = new URL(url).pathname.split("/").at(-1);
      const body =
        endpoint === "get_bot_qrcode"
          ? {
              qrcode: "QR",
              qrcode_img_content: "https://liteapp.weixin.qq.com/q/1",
            }
          : { ret: 0, msgs: [], get_updates_buf: "buf-1" };
      return {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(body)),
      };
    },
  };
});

const TOKEN = "wx-bot-token-SECRET-0123456789abcdef";
const BASE = "https://ilinkbot.weixin.qq.com";
const ANN = "ann@im.wechat";
const closed = { allow: [], loopback: false, invalid: [] };
const PROXY_KEYS = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
];
const saved = Object.fromEntries(
  PROXY_KEYS.map((key) => [key, process.env[key]]),
);

afterEach(() => {
  sent.calls.length = 0;
  sent.blocked = false;
  for (const key of PROXY_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

async function setup() {
  for (const key of PROXY_KEYS) delete process.env[key];
  const clock = { now: 1_000_000 };
  const w = await world({
    captain: true,
    channels: {
      timer: false,
      now: () => clock.now,
      backoffBaseMs: 1_000,
      weixin: { longPollMs: 50, probeMs: 50 },
    },
  });
  const channels = w.host.product.channels;
  const add = async () =>
    (await w.client.call("channels", "add", {
      platform: "weixin",
      name: "My WeChat",
      token: TOKEN,
      baseUrl: BASE,
      allowedSenders: [ANN],
      target: { kind: "captain" },
      enabled: true,
    })) as { channel: { id: string } };
  const login = async () =>
    await w.client.call("channels", "weixinLoginStart", {});
  return { w, clock, channels, add, login };
}

describe("the requests of a WeChat channel", () => {
  it("go through safeFetch to the saved gateway address, with the headers and the bot token, closed to private networks", async () => {
    const t = await setup();
    await t.add();
    await t.channels.tick();
    const [first] = sent.calls;
    expect(first!.url).toBe(`${BASE}/ilink/bot/getupdates`);
    expect(first!.init).toMatchObject({
      method: "POST",
      allowPrivateNetwork: false,
      headers: {
        "Content-Type": "application/json",
        AuthorizationType: "ilink_bot_token",
        "iLink-App-Id": "bot",
        "iLink-App-ClientVersion": "132102",
        Authorization: `Bearer ${TOKEN}`,
      },
    });
    expect(first!.init.headers["X-WECHAT-UIN"]).toMatch(/^[a-z0-9+/=]+$/i);
    expect(JSON.parse(first!.init.body)).toMatchObject({
      get_updates_buf: "",
      base_info: { channel_version: "2.4.6" },
    });
    expect(first!.init.proxy).toBeUndefined();
    // Only the saved gateway was asked.
    expect(sent.calls.every((call) => call.url.startsWith(BASE))).toBe(true);
  });

  it("use the proxy of the environment, except for a host NO_PROXY names", async () => {
    const t = await setup();
    process.env.HTTPS_PROXY = "http://127.0.0.1:7890";
    await t.add();
    await t.channels.tick();
    expect(sent.calls[0]!.init.proxy).toBe("http://127.0.0.1:7890");

    process.env.NO_PROXY = "weixin.qq.com";
    await t.login();
    const qr = sent.calls.find((call) => call.url.includes("get_bot_qrcode"))!;
    expect(qr.init.proxy).toBeUndefined();
  });

  it("refuse a private address by default, say where to open it, and let it through once web.privateNetwork lists it", async () => {
    const t = await setup();
    sent.blocked = true;
    const { channel } = await t.add();
    await t.channels.tick();
    const view = t.channels.list().find((item) => item.id === channel.id)!;
    expect(view).toMatchObject({
      status: "error",
      lastError: expect.stringMatching(
        /in a private network.*Settings › Network › Private network/,
      ),
    });
    expect(view.lastError).not.toContain(TOKEN);
    expect(sent.calls.at(-1)!.init.allowPrivateNetwork).toBe(false);

    t.w.host.product.setPrivateNetwork({ ...closed, allow: ["198.18.0.0/15"] });
    sent.blocked = false;
    await t.login();
    expect(sent.calls.at(-1)!.init.allowPrivateNetwork).toEqual({
      allow: ["198.18.0.0/15"],
      loopback: false,
    });

    t.w.host.product.setPrivateNetwork(undefined);
    await t.login();
    expect(sent.calls.at(-1)!.init.allowPrivateNetwork).toBe(false);
  });

  it("send the QR login through safeFetch too, to the default gateway, with no bot token", async () => {
    const t = await setup();
    await t.login();
    const [qr] = sent.calls;
    expect(qr!.url).toBe(
      "https://ilinkai.weixin.qq.com/ilink/bot/get_bot_qrcode?bot_type=3",
    );
    expect(qr!.init.allowPrivateNetwork).toBe(false);
    expect(qr!.init.headers.Authorization).toBeUndefined();
  });
});

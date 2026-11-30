/**
 * QR login of the WeChat (ClawBot / iLink) channel: gets the bot token and gateway address by scanning,
 * so they need not be copied from another client.
 *
 * Protocol source: `@tencent-weixin/openclaw-weixin` 2.4.6 (`src/auth/login-qr.ts`, `src/api/api.ts`).
 * Nothing here has run against the real gateway: only a fake one.
 * - `get_bot_qrcode`: POST https://ilinkai.weixin.qq.com/ilink/bot/get_bot_qrcode?bot_type=3 with
 *   `{"local_token_list": []}` (the official client sends the tokens of the accounts logged in on its machine;
 *   this host sends none). `qrcode_img_content` is a URL, not an image: the official client draws it as the QR code.
 * - `get_qrcode_status`: GET {host}/ilink/bot/get_qrcode_status?qrcode=…[&verify_code=…]. The gateway holds the
 *   request up to 35 seconds. The client deadline passing, or an HTTP error from the gateway, counts as `wait`.
 * - `scaned_but_redirect` moves the next polls to `https://<redirect_host>` (checked like any gateway address);
 *   `binded_redirect` issues no credentials; `expired` and `verify_code_blocked` get a new QR code, three QR codes
 *   at most in all; `confirmed` carries `bot_token`, `ilink_bot_id` and `baseurl` (and `ilink_user_id`, the
 *   person who scanned). The whole login waits 8 minutes, a QR code lives 5.
 *
 * The client drives the polling: each `status` call is one request to the gateway, so a login nobody asks about
 * makes no request and its session (in memory only) is dropped when its time is up. The QR code string and the
 * token never reach a log or an error message; the token leaves only in the `confirmed` answer.
 */
import type {
  WeixinLoginFailure,
  WeixinLoginView,
} from "@eta/client-contracts";
import type { ChannelHttp } from "./adapter";
import { randomUUID } from "node:crypto";
import { ChannelTimeoutError } from "./adapter";
import {
  DEFAULT_BASE_URL,
  parseWeixinBaseUrl,
  WEIXIN_APP_HEADERS,
  weixinHeaders,
} from "./weixin";

const BOT_TYPE = "3";
const MAX_QR_CODES = 3;
const MAX_SESSIONS = 4;
const TOTAL_MS = 8 * 60_000;
const QR_TTL_MS = 5 * 60_000;
const POLL_MS = 35_000;

export interface WeixinLoginOptions {
  http: ChannelHttp;
  now?: (() => number) | undefined;
  /** Test tuning: the deadline of one status request. */
  pollMs?: number | undefined;
}

interface QrReply {
  qrcode?: string;
  qrcode_img_content?: string;
}

interface StatusReply {
  status?: string;
  bot_token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  redirect_host?: string;
  ilink_user_id?: string;
}

interface Session {
  id: string;
  qrcode: string;
  qrUrl: string;
  qrAt: number;
  startedAt: number;
  /** Where the next status request goes; moves on `scaned_but_redirect`. */
  host: string;
  /** Which QR code this is, from 1. */
  attempt: number;
  state: "wait" | "scanned" | "verify";
  /** A verification code the user entered and the gateway has not answered yet. */
  verifyCode: string | undefined;
  wrongCode: boolean;
  polling: Promise<WeixinLoginView> | undefined;
  expiry: ReturnType<typeof setTimeout>;
}

const FAILURES: Record<WeixinLoginFailure, string> = {
  binded:
    "This WeChat account is already bound and the gateway issued no new credentials",
  expired: "The QR code expired too many times",
  blocked: "Too many wrong verification codes",
  timeout: "The login took longer than 8 minutes",
  host_rejected:
    "WeChat sent a gateway address outside weixin.qq.com, which is not used",
  incomplete: "WeChat confirmed the login without credentials",
  cancelled: "The login was cancelled",
  error: "",
};

export class WeixinLogin {
  readonly #http: ChannelHttp;
  readonly #now: () => number;
  readonly #pollMs: number;
  readonly #sessions = new Map<string, Session>();

  constructor(options: WeixinLoginOptions) {
    this.#http = options.http;
    this.#now = options.now ?? Date.now;
    this.#pollMs = options.pollMs ?? POLL_MS;
  }

  async start(): Promise<WeixinLoginView> {
    if (this.#sessions.size >= MAX_SESSIONS)
      throw new Error(
        "Too many WeChat logins are open; finish or cancel one first",
      );
    const qr = await this.#fetchQr();
    const now = this.#now();
    const id = randomUUID();
    const session: Session = {
      id,
      qrcode: qr.qrcode,
      qrUrl: qr.qrUrl,
      qrAt: now,
      startedAt: now,
      host: DEFAULT_BASE_URL,
      attempt: 1,
      state: "wait",
      verifyCode: undefined,
      wrongCode: false,
      polling: undefined,
      expiry: setTimeout(() => this.#sessions.delete(id), TOTAL_MS),
    };
    session.expiry.unref();
    this.#sessions.set(id, session);
    return this.#view(session);
  }

  /** One request to the gateway, carrying the code the user entered if there is one. */
  status(sessionId: string, verifyCode?: string): Promise<WeixinLoginView> {
    const session = this.#sessions.get(sessionId);
    if (session === undefined)
      return Promise.reject(
        new Error("No such WeChat login: it ended or was cancelled"),
      );
    if (verifyCode !== undefined && verifyCode.trim() !== "")
      session.verifyCode = verifyCode.trim();
    // Like the official client, a login that waits for a code does not ask again before it has one.
    if (session.polling !== undefined) return session.polling;
    if (session.state === "verify" && session.verifyCode === undefined)
      return Promise.resolve(this.#view(session));
    const polling = this.#step(session).finally(() => {
      session.polling = undefined;
    });
    session.polling = polling;
    return polling;
  }

  /** Ends the login: no further request is made for it. */
  cancel(sessionId: string): void {
    const session = this.#sessions.get(sessionId);
    if (session !== undefined) this.#end(session);
  }

  close(): void {
    for (const session of [...this.#sessions.values()]) this.#end(session);
  }

  #end(session: Session): void {
    clearTimeout(session.expiry);
    this.#sessions.delete(session.id);
  }

  #view(session: Session): WeixinLoginView {
    return {
      sessionId: session.id,
      state: session.state,
      qrUrl: session.qrUrl,
      ...(session.wrongCode ? { wrongCode: true } : {}),
    };
  }

  #fail(
    session: Session,
    reason: WeixinLoginFailure,
    message = FAILURES[reason],
  ): WeixinLoginView {
    this.#end(session);
    return {
      sessionId: session.id,
      state: "failed",
      reason,
      message,
    };
  }

  /** What an error says, without the QR code the request carried. */
  #said(session: Session, error: unknown): string {
    let text = error instanceof Error ? error.message : String(error);
    for (const secret of [session.qrcode, encodeURIComponent(session.qrcode)])
      text = text.split(secret).join("***");
    return text;
  }

  async #step(session: Session): Promise<WeixinLoginView> {
    const now = this.#now();
    if (now - session.startedAt >= TOTAL_MS)
      return this.#fail(session, "timeout");
    if (now - session.qrAt >= QR_TTL_MS) return this.#renew(session, "expired");

    let reply: StatusReply;
    const sent = session.verifyCode;
    try {
      reply = await this.#poll(session, sent);
    } catch (error) {
      return this.#fail(session, "error", this.#said(session, error));
    }
    if (!this.#sessions.has(session.id))
      return this.#fail(session, "cancelled");

    session.wrongCode = false;
    switch (reply.status) {
      case "wait":
        session.state = "wait";
        break;
      case "scaned":
        session.verifyCode = undefined;
        session.state = "scanned";
        break;
      case "need_verifycode":
        // Asked again after a code was sent: the gateway did not take it.
        session.wrongCode = sent !== undefined;
        session.verifyCode = undefined;
        session.state = "verify";
        break;
      case "expired":
        return this.#renew(session, "expired");
      case "verify_code_blocked":
        session.verifyCode = undefined;
        return this.#renew(session, "blocked");
      case "binded_redirect":
        return this.#fail(session, "binded");
      case "scaned_but_redirect":
        if (reply.redirect_host !== undefined && reply.redirect_host !== "") {
          try {
            session.host = parseWeixinBaseUrl(`https://${reply.redirect_host}`);
          } catch {
            return this.#fail(session, "host_rejected");
          }
        }
        session.state = "scanned";
        break;
      case "confirmed":
        return this.#confirmed(session, reply);
    }
    return this.#view(session);
  }

  #confirmed(session: Session, reply: StatusReply): WeixinLoginView {
    if (!reply.bot_token || !reply.ilink_bot_id)
      return this.#fail(session, "incomplete");
    let baseUrl = DEFAULT_BASE_URL;
    if (reply.baseurl !== undefined && reply.baseurl !== "") {
      try {
        baseUrl = parseWeixinBaseUrl(reply.baseurl);
      } catch {
        return this.#fail(session, "host_rejected");
      }
    }
    this.#end(session);
    return {
      sessionId: session.id,
      state: "confirmed",
      botToken: reply.bot_token,
      baseUrl,
      ...(reply.ilink_user_id === undefined || reply.ilink_user_id === ""
        ? {}
        : { userId: reply.ilink_user_id }),
    };
  }

  /** A new QR code in place of one that expired or whose code was blocked; the third one is the last. */
  async #renew(
    session: Session,
    why: "expired" | "blocked",
  ): Promise<WeixinLoginView> {
    if (session.attempt >= MAX_QR_CODES) return this.#fail(session, why);
    let qr: { qrcode: string; qrUrl: string };
    try {
      qr = await this.#fetchQr();
    } catch (error) {
      return this.#fail(session, "error", this.#said(session, error));
    }
    if (!this.#sessions.has(session.id))
      return this.#fail(session, "cancelled");
    session.attempt += 1;
    session.qrcode = qr.qrcode;
    session.qrUrl = qr.qrUrl;
    session.qrAt = this.#now();
    session.state = "wait";
    session.wrongCode = false;
    session.verifyCode = undefined;
    return { ...this.#view(session), renewed: why };
  }

  async #fetchQr(): Promise<{ qrcode: string; qrUrl: string }> {
    const response = await this.#http(
      `${DEFAULT_BASE_URL}/ilink/bot/get_bot_qrcode?bot_type=${BOT_TYPE}`,
      {
        method: "POST",
        headers: weixinHeaders(),
        body: JSON.stringify({ local_token_list: [] }),
      },
    );
    if (response.status < 200 || response.status >= 300)
      throw new Error(`WeChat get_bot_qrcode failed (HTTP ${response.status})`);
    const reply = parse<QrReply>(response.text, "get_bot_qrcode");
    if (!reply.qrcode || !reply.qrcode_img_content)
      throw new Error("WeChat get_bot_qrcode returned no QR code");
    return { qrcode: reply.qrcode, qrUrl: reply.qrcode_img_content };
  }

  /** `wait` when the client deadline passes or the gateway answers with an HTTP error, as the official client does. */
  async #poll(
    session: Session,
    verifyCode: string | undefined,
  ): Promise<StatusReply> {
    const query = `qrcode=${encodeURIComponent(session.qrcode)}${
      verifyCode === undefined
        ? ""
        : `&verify_code=${encodeURIComponent(verifyCode)}`
    }`;
    let response;
    try {
      response = await this.#http(
        `${session.host}/ilink/bot/get_qrcode_status?${query}`,
        {
          method: "GET",
          headers: { ...WEIXIN_APP_HEADERS },
          timeoutMs: this.#pollMs,
        },
      );
    } catch (error) {
      if (error instanceof ChannelTimeoutError) return { status: "wait" };
      throw error;
    }
    if (response.status < 200 || response.status >= 300)
      return { status: "wait" };
    return parse<StatusReply>(response.text, "get_qrcode_status");
  }
}

function parse<T extends object>(text: string, call: string): T {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  if (typeof value !== "object" || value === null)
    throw new Error(`WeChat ${call} returned an unreadable response`);
  return value as T;
}

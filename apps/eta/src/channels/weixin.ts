/**
 * Personal WeChat adapter (ClawBot / iLink): reads the private text messages sent to a bot with the
 * gateway's `getupdates` long poll, so no public address is needed, and answers with `sendmessage`.
 *
 * Protocol source: `@tencent-weixin/openclaw-weixin` 2.4.6 (`src/api`, `src/monitor`, `src/messaging`).
 * Nothing here has run against the real gateway: only a fake one.
 * - Requests go to the `baseurl` the QR login returned, never to a hard-coded host. The bot token is a
 *   bearer credential, so the address must be https, under `weixin.qq.com`, with no credentials in it.
 * - A response succeeds only when HTTP is 2xx, the body is JSON (the content type is not trusted) and both
 *   `ret` and `errcode` are 0 or absent. `-14` in either is a stale token: `ChannelAuthError`.
 * - The read position (`get_updates_buf`) moves only on success and when non-empty. A long poll the client
 *   deadline ends is an empty answer, not a failure; the next deadline is the server's
 *   `longpolling_timeout_ms` when positive. Every message of a batch carries the position the batch was
 *   asked from, so a crash in the middle of it reads the batch again (the message ids make a repeat harmless).
 * - Only `message_type` 1 (from a person) without a `group_id` is read. Text, and voice WeChat already
 *   transcribed (`voice_item.text`), become messages; pictures, files, video and the rest are left out.
 * - A reply needs the `context_token` of the sender's latest message. They are kept in memory, per sender, for
 *   the life of the process (not saved: the source has no expiry for them). A sender who has not written since
 *   eta started cannot be answered, and the send says so.
 * - WeChat has no buttons and no command menu, and shows no Markdown: text goes out as it is, in pieces of at
 *   most `textChunkLimit` (4000).
 * - A file goes the way the official client sends one: `getuploadurl` with the sizes, the md5 and a random key, the
 *   file encrypted with AES-128-ECB and posted to the CDN address that gives (`upload_full_url`, else the default
 *   CDN with `upload_param`), whose `x-encrypted-param` header is the download reference; then one `sendmessage`
 *   with the caption as text (when there is one) and one with an `image_item` or a `file_item`. The `aes_key` of
 *   an item is the base64 of the key's *hex text*. The source has no limit for sending; the 100 MB here is the
 *   one size it names (for receiving). The CDN address is the gateway's to give, so it must pass the same test as
 *   the gateway address, and it is never put in an error: it is signed.
 * - "Typing" is `sendtyping` with a `typing_ticket` that `getconfig` gives for the sender (the official client
 *   keeps one per sender and asks again within a day; no ticket, no mark). Status 1 shows it, 2 takes it away.
 * - `notifystart` and `notifystop` are not called: nothing in the official source makes `getupdates` depend on
 *   them. Whether the gateway does is not verified without a live token.
 */
import type {
  ChannelAdapter,
  ChannelEvent,
  ChannelFile,
  ChannelHttp,
  ChannelMessage,
} from "./adapter";
import { Buffer } from "node:buffer";
import {
  createCipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { ChannelAuthError, ChannelTimeoutError } from "./adapter";

export const DEFAULT_BASE_URL = "https://ilinkai.weixin.qq.com";
const CHANNEL_VERSION = "2.4.6";
/** `(major << 16) | (minor << 8) | patch` of `CHANNEL_VERSION`. */
const CLIENT_VERSION = "132102";
/** Sent with every request of the gateway, the QR login included. */
export const WEIXIN_APP_HEADERS = {
  "iLink-App-Id": "bot",
  "iLink-App-ClientVersion": CLIENT_VERSION,
};
const STALE_TOKEN_CODE = -14;
const DEFAULT_LONG_POLL_MS = 35_000;
const DEFAULT_PROBE_MS = 5_000;
const SEND_TIMEOUT_MS = 15_000;
/** The deadline of `getconfig` and `sendtyping`, the official client's. */
const TYPING_TIMEOUT_MS = 10_000;
/** How long a `typing_ticket` is kept; the official client asks again at a random time within a day. */
const TICKET_TTL_MS = 24 * 60 * 60_000;
/** How long a failed `getconfig` is not asked again. */
const TICKET_RETRY_MS = 60_000;
const TYPING = 1;
const TYPING_CANCEL = 2;
/** The official channel's `textChunkLimit`. */
const MAX_TEXT = 4_000;
/** The most senders whose `context_token` is kept; the one written to longest ago goes first. */
const MAX_CONTEXT_TOKENS = 200;
const MESSAGE_FROM_USER = 1;
const MESSAGE_FROM_BOT = 2;
const STATE_FINISH = 2;
const ITEM_TEXT = 1;
const ITEM_VOICE = 3;
const ITEM_IMAGE = 2;
const ITEM_FILE = 4;
/** `UploadMediaType` of `getuploadurl`. */
const UPLOAD_IMAGE = 1;
const UPLOAD_FILE = 3;
/** Where the official client uploads when `getuploadurl` gives only an `upload_param`. */
const DEFAULT_CDN_URL = "https://novac2c.cdn.weixin.qq.com/c2c";
/** What the official client's table of extensions calls a picture. */
const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
]);
/** The one size the official source names (for receiving); it has no limit for sending. */
const MAX_FILE_BYTES = 100 * 1024 * 1024;
/** An upload of tens of MB takes longer than the usual request. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
/** The official client tries a CDN upload up to this many times, and stops at once on a 4xx. */
const UPLOAD_TRIES = 3;
/** Visible ASCII: a token goes into a header, so nothing that could end it or start another. */
const TOKEN_FORMAT = /^[\x21-\x7E]+$/;
const SENDER_FORMAT = /^[\w.=-]+@im\.wechat$/;
/** `/name` and `/name args`; WeChat has no `@bot` suffix. */
const COMMAND_FORMAT = /^\/(\w{1,32})(?:\s([\s\S]*))?$/;

export interface WeixinOptions {
  /** Client deadline of the first long poll, before the server has suggested one. */
  longPollMs?: number | undefined;
  /** How long the first check of a token waits for the gateway to answer; no answer by then is taken as accepted. */
  probeMs?: number | undefined;
}

interface WeixinItem {
  type?: number;
  text_item?: { text?: string };
  voice_item?: { text?: string };
}

interface WeixinMessage {
  seq?: number;
  message_id?: number;
  from_user_id?: string;
  group_id?: string;
  message_type?: number;
  item_list?: WeixinItem[];
  context_token?: string;
}

interface WeixinReply {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  msgs?: WeixinMessage[];
  get_updates_buf?: string;
  longpolling_timeout_ms?: number;
  /** From `getconfig`. */
  typing_ticket?: string;
  /** From `getuploadurl`. */
  upload_param?: string;
  upload_full_url?: string;
}

interface WeixinMedia {
  encrypt_query_param: string;
  aes_key: string;
  encrypt_type: 1;
}

/** A gateway address the token may be sent to: https, under weixin.qq.com, without credentials. A missing one is the default. */
export function parseWeixinBaseUrl(raw: string | undefined): string {
  const text = raw?.trim() ?? "";
  if (text === "") return DEFAULT_BASE_URL;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("The gateway address is not a valid URL");
  }
  if (url.protocol !== "https:")
    throw new Error("The gateway address must use https");
  // The token is sent to this host as a bearer credential.
  if (
    url.hostname !== "weixin.qq.com" &&
    !url.hostname.endsWith(".weixin.qq.com")
  )
    throw new Error("The gateway address must be under weixin.qq.com");
  if (url.username !== "" || url.password !== "")
    throw new Error("The gateway address must not contain credentials");
  return url.origin + url.pathname.replace(/\/$/, "");
}

/** The headers of a gateway request; `token` is the bearer credential, left out for the QR login. */
export function weixinHeaders(token?: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    AuthorizationType: "ilink_bot_token",
    // A random uint32 as a decimal string in base64, new for every request.
    "X-WECHAT-UIN": Buffer.from(
      String(randomBytes(4).readUInt32BE(0)),
    ).toString("base64"),
    ...WEIXIN_APP_HEADERS,
    ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
  };
}

export function createWeixinAdapter(
  options: WeixinOptions = {},
): ChannelAdapter {
  const initialLongPollMs = options.longPollMs ?? DEFAULT_LONG_POLL_MS;
  const probeMs = options.probeMs ?? DEFAULT_PROBE_MS;
  /**
   * The `context_token`s, per account (gateway and token). They outlive a session, which is opened
   * again after every failure, so an error does not make the senders unanswerable.
   */
  const contextTokens = new Map<string, Map<string, string>>();
  return {
    platform: "weixin",
    name: "WeChat",
    maxText: MAX_TEXT,
    // There is no menu to fill; the number only has to be larger than the commands there are.
    maxCommands: 100,
    buttons: false,
    commandMenu: false,
    parseBaseUrl: parseWeixinBaseUrl,
    parseToken: (raw) => {
      const token = raw.trim();
      // The message never repeats the token.
      if (!TOKEN_FORMAT.test(token))
        throw new Error(
          "The token is not a WeChat bot token (visible characters, no spaces)",
        );
      return token;
    },
    parseSender: (raw) => {
      const id = raw.trim();
      if (!SENDER_FORMAT.test(id))
        throw new Error(
          `Sender "${id}" is not a WeChat user id (like abc123@im.wechat)`,
        );
      return id;
    },
    open: async ({ token, baseUrl: raw, cursor: saved, http }) => {
      const base = parseWeixinBaseUrl(raw);
      const accountKey = `${base} ${token}`;
      const tokens = contextTokens.get(accountKey) ?? new Map<string, string>();
      contextTokens.set(accountKey, tokens);
      /** The `typing_ticket` of each sender, asked for the first time one is shown. */
      const tickets = new Map<string, { ticket: string; until: number }>();
      /** A failed ask is kept as no ticket for a minute, so a gateway that fails is not asked every few seconds. */
      const ticketFor = async (to: string): Promise<string> => {
        const kept = tickets.get(to);
        if (kept !== undefined && kept.until > Date.now()) return kept.ticket;
        let ticket = "";
        let ttl = TICKET_RETRY_MS;
        try {
          const contextToken = tokens.get(to);
          const reply = await post(
            http,
            base,
            token,
            "getconfig",
            {
              ilink_user_id: to,
              ...(contextToken === undefined
                ? {}
                : { context_token: contextToken }),
            },
            TYPING_TIMEOUT_MS,
          );
          ticket = reply.typing_ticket ?? "";
          ttl = TICKET_TTL_MS;
        } finally {
          tickets.set(to, { ticket, until: Date.now() + ttl });
        }
        return ticket;
      };
      const typing = async (to: string, status: number, ticket: string) => {
        if (ticket === "") return;
        await post(
          http,
          base,
          token,
          "sendtyping",
          { ilink_user_id: to, typing_ticket: ticket, status },
          TYPING_TIMEOUT_MS,
        );
      };
      /** The `context_token` a sender can be answered with; there is none until they write. */
      const contextOf = (to: string): string => {
        const contextToken = tokens.get(to);
        if (contextToken === undefined)
          throw new Error(
            "WeChat can only be answered after the sender has written to the bot since eta started: no context_token for them yet",
          );
        return contextToken;
      };
      const sendItem = async (
        to: string,
        contextToken: string,
        item: Record<string, unknown>,
      ) => {
        await post(
          http,
          base,
          token,
          "sendmessage",
          {
            msg: {
              from_user_id: "",
              to_user_id: to,
              client_id: `eta-weixin-${randomUUID()}`,
              message_type: MESSAGE_FROM_BOT,
              message_state: STATE_FINISH,
              item_list: [item],
              context_token: contextToken,
            },
          },
          SEND_TIMEOUT_MS,
        );
      };
      let nextTimeoutMs = initialLongPollMs;
      const getUpdates = async (cursor: string, timeoutMs: number) => {
        const reply = await post(
          http,
          base,
          token,
          "getupdates",
          {
            get_updates_buf: cursor,
          },
          timeoutMs,
        );
        if (
          typeof reply.longpolling_timeout_ms === "number" &&
          reply.longpolling_timeout_ms > 0
        )
          nextTimeoutMs = reply.longpolling_timeout_ms;
        return reply;
      };
      // Asking with an empty cursor shows whether the token works (a rejected one is answered at once) and
      // where the backlog ends. When the gateway holds the request instead, nothing is waiting and the first
      // position is empty. An account that has a position is not asked: the answer would be dropped and could
      // move it, and its first poll shows a rejected token.
      const probe = async (): Promise<string> => {
        try {
          return (await getUpdates("", probeMs)).get_updates_buf ?? "";
        } catch (error) {
          if (error instanceof ChannelTimeoutError) return "";
          throw error;
        }
      };
      let probed: { cursor: string } | undefined =
        saved === null || saved === undefined
          ? { cursor: await probe() }
          : undefined;
      return {
        kind: "poll",
        baseline: async () => {
          const first = probed ?? { cursor: await probe() };
          probed = undefined;
          return first.cursor;
        },
        poll: async (cursor) => {
          let reply: WeixinReply;
          try {
            reply = await getUpdates(cursor, nextTimeoutMs);
          } catch (error) {
            if (error instanceof ChannelTimeoutError)
              return { events: [], cursor };
            throw error;
          }
          const events: ChannelEvent[] = [];
          for (const message of reply.msgs ?? []) {
            const event = messageOf(message, cursor, tokens);
            if (event !== undefined) events.push(event);
          }
          return {
            events,
            cursor:
              reply.get_updates_buf === undefined ||
              reply.get_updates_buf === ""
                ? cursor
                : reply.get_updates_buf,
          };
        },
        // WeChat has no command menu and no buttons.
        setCommands: async () => {},
        answer: async () => {},
        clearButtons: async () => {},
        typing: async (to) => typing(to, TYPING, await ticketFor(to)),
        // Only a ticket already asked for: a mark that was never shown has nothing to take away.
        stopTyping: async (to) =>
          typing(to, TYPING_CANCEL, tickets.get(to)?.ticket ?? ""),
        send: async (to, text) =>
          sendItem(to, contextOf(to), {
            type: ITEM_TEXT,
            text_item: { text },
          }),
        sendFile: async (to, file, caption) => {
          // Nothing is asked of the gateway for a sender who cannot be answered or a file that is too big.
          const contextToken = contextOf(to);
          if (file.bytes.byteLength > MAX_FILE_BYTES)
            throw new Error(
              `${Math.ceil(file.bytes.byteLength / (1024 * 1024))} MB is over the ${MAX_FILE_BYTES / (1024 * 1024)} MB eta sends to WeChat`,
            );
          const image = IMAGE_TYPES.has(file.contentType);
          const media = await upload(http, base, token, to, file, image);
          if (caption !== "")
            await sendItem(to, contextToken, {
              type: ITEM_TEXT,
              text_item: { text: caption },
            });
          await sendItem(
            to,
            contextToken,
            image
              ? {
                  type: ITEM_IMAGE,
                  image_item: { media: media.ref, mid_size: media.cipherSize },
                }
              : {
                  type: ITEM_FILE,
                  file_item: {
                    media: media.ref,
                    file_name: file.name,
                    len: String(file.bytes.byteLength),
                  },
                },
          );
        },
      };
    },
  };
}

/** An address the gateway gave for a CDN upload: https, under weixin.qq.com, without credentials. It is signed, so it is never quoted. */
function cdnUrlOf(raw: string): string {
  const refused = new Error(
    "WeChat gave an upload address that is not https under weixin.qq.com, so the file was not uploaded",
  );
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw refused;
  }
  if (
    url.protocol !== "https:" ||
    (url.hostname !== "weixin.qq.com" &&
      !url.hostname.endsWith(".weixin.qq.com")) ||
    url.username !== "" ||
    url.password !== ""
  )
    throw refused;
  return url.href;
}

/**
 * Put a file on WeChat's CDN, encrypted: what `getuploadurl` is asked, the AES-128-ECB ciphertext posted, and the
 * reference to put in the message. The CDN gets no token. Nothing thrown holds the CDN address.
 */
async function upload(
  http: ChannelHttp,
  base: string,
  token: string,
  to: string,
  file: ChannelFile,
  image: boolean,
): Promise<{ ref: WeixinMedia; cipherSize: number }> {
  const key = randomBytes(16);
  const cipher = createCipheriv("aes-128-ecb", key, null);
  const ciphertext = Buffer.concat([cipher.update(file.bytes), cipher.final()]);
  const filekey = randomBytes(16).toString("hex");
  const reply = await post(
    http,
    base,
    token,
    "getuploadurl",
    {
      filekey,
      media_type: image ? UPLOAD_IMAGE : UPLOAD_FILE,
      to_user_id: to,
      rawsize: file.bytes.byteLength,
      rawfilemd5: createHash("md5").update(file.bytes).digest("hex"),
      filesize: ciphertext.length,
      no_need_thumb: true,
      aeskey: key.toString("hex"),
    },
    SEND_TIMEOUT_MS,
  );
  const full = reply.upload_full_url?.trim() ?? "";
  const param = reply.upload_param ?? "";
  if (full === "" && param === "")
    throw new Error("WeChat getuploadurl gave no upload address");
  const target = cdnUrlOf(
    full !== ""
      ? full
      : `${DEFAULT_CDN_URL}/upload?encrypted_query_param=${encodeURIComponent(param)}&filekey=${encodeURIComponent(filekey)}`,
  );
  let failure = "no answer";
  for (let attempt = 1; attempt <= UPLOAD_TRIES; attempt += 1) {
    let response;
    try {
      response = await http(target, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: ciphertext,
        timeoutMs: UPLOAD_TIMEOUT_MS,
      });
    } catch (error) {
      // What the network layer says may quote the address, which is signed.
      failure =
        error instanceof ChannelTimeoutError
          ? error.message
          : "the request failed";
      continue;
    }
    if (response.status >= 400 && response.status < 500)
      throw new Error(
        `WeChat CDN refused the upload (HTTP ${response.status}): ${response.headers.get("x-error-message")?.slice(0, 200) ?? "no message"}`,
      );
    const encrypted = response.headers.get("x-encrypted-param");
    if (response.status === 200 && encrypted !== null && encrypted !== "")
      return {
        ref: {
          encrypt_query_param: encrypted,
          aes_key: Buffer.from(key.toString("hex")).toString("base64"),
          encrypt_type: 1,
        },
        cipherSize: ciphertext.length,
      };
    failure =
      response.status === 200
        ? "the answer had no x-encrypted-param"
        : `HTTP ${response.status}`;
  }
  throw new Error(
    `WeChat CDN upload failed after ${UPLOAD_TRIES} tries: ${failure}`,
  );
}

/**
 * The message a person sent, or undefined when it is not a private text (or transcribed voice) message.
 * The sender's `context_token` is kept, whatever the message holds, for the reply.
 */
function messageOf(
  message: WeixinMessage,
  cursor: string,
  tokens: Map<string, string>,
): ChannelMessage | undefined {
  if (message.message_type !== MESSAGE_FROM_USER) return undefined;
  if (message.group_id !== undefined && message.group_id !== "")
    return undefined;
  const sender = message.from_user_id;
  if (sender === undefined || sender === "") return undefined;
  if (message.context_token !== undefined && message.context_token !== "") {
    // Written last is the newest: the sender moves to the end of the order.
    tokens.delete(sender);
    tokens.set(sender, message.context_token);
    const oldest =
      tokens.size > MAX_CONTEXT_TOKENS ? tokens.keys().next() : undefined;
    if (oldest?.value !== undefined) tokens.delete(oldest.value);
  }
  // The id is what keeps a message from being written twice, so one without it cannot be read.
  const id = message.message_id ?? message.seq;
  if (id === undefined) return undefined;
  for (const item of message.item_list ?? []) {
    const typed = item.type === ITEM_TEXT ? item.text_item?.text : undefined;
    const text =
      typed ?? (item.type === ITEM_VOICE ? item.voice_item?.text : undefined);
    if (text === undefined || text === "") continue;
    const command = typed === undefined ? null : COMMAND_FORMAT.exec(typed);
    return {
      kind: "message",
      id: String(id),
      cursor,
      senderId: sender,
      senderName: sender,
      text,
      ...(command === null
        ? {}
        : {
            command: {
              name: command[1]!.toLowerCase(),
              args: (command[2] ?? "").trim(),
            },
          }),
    };
  }
  return undefined;
}

/** One gateway call. Errors never carry the request headers, which hold the token. */
async function post(
  http: ChannelHttp,
  base: string,
  token: string,
  endpoint: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<WeixinReply> {
  const response = await http(`${base}/ilink/bot/${endpoint}`, {
    method: "POST",
    headers: weixinHeaders(token),
    body: JSON.stringify({
      ...body,
      base_info: { channel_version: CHANNEL_VERSION },
    }),
    timeoutMs,
  });
  if (response.status < 200 || response.status >= 300)
    throw new Error(`WeChat ${endpoint} failed (HTTP ${response.status})`);
  let reply: WeixinReply;
  try {
    reply = JSON.parse(response.text) as WeixinReply;
  } catch {
    throw new Error(
      `WeChat ${endpoint} returned an unreadable response (HTTP ${response.status})`,
    );
  }
  if (reply.ret === STALE_TOKEN_CODE || reply.errcode === STALE_TOKEN_CODE)
    throw new ChannelAuthError(
      "WeChat rejected the bot token (-14: it is stale); log in again or enter a new token",
    );
  if ((reply.ret ?? 0) !== 0 || (reply.errcode ?? 0) !== 0)
    throw new Error(
      `WeChat ${endpoint} failed (ret=${reply.ret ?? 0}, errcode=${reply.errcode ?? 0}): ${reply.errmsg ?? "no message"}`,
    );
  return reply;
}

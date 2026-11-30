/**
 * Telegram adapter: reads a bot's direct messages (text, photos, images sent as files) and button
 * presses with the Bot API's `getUpdates` long poll, so no public address is needed.
 *
 * - Only `message` and `callback_query` updates are read (`allowed_updates`). Group and channel
 *   messages, edits, other media, and anything from bots (this one included) are left out here, so
 *   the service never sees them. A text that starts with `/` carries its command.
 * - A direct chat's id is its user's id, so the sender id is also where a reply goes.
 * - A picture is not downloaded here: the message carries `download`, which the service calls once
 *   the sender is let in. `getFile` gives a path, and the file is read from
 *   `/file/bot<token>/<path>` (the token is in that URL like in every Bot API URL). Telegram hands
 *   over files up to 20 MB only.
 * - A file an agent sends goes as multipart (`sendPhoto` for a PNG, JPEG or WebP up to 10 MB, else
 *   `sendDocument`, up to 50 MB); a photo Telegram answers 400 to (its size or shape limits) is sent
 *   once more as a document. The caption is plain text.
 * - One bot token has one `getUpdates` reader; a second one gets 409.
 * - Errors this file makes never carry the request URL, which holds the token (the service also
 *   cuts the token out of any error that does).
 */
import type {
  ChannelAdapter,
  ChannelButton,
  ChannelCallback,
  ChannelCommand,
  ChannelEvent,
  ChannelHttp,
  ChannelImage,
  ChannelMessage,
  ChannelPoll,
} from "./adapter";
import {
  ChannelAuthError,
  ChannelConflictError,
  ChannelFileUnavailableError,
  ChannelRateLimitedError,
} from "./adapter";
import {
  escapeMarkdown,
  markdownPieces,
  toTelegramHtml,
} from "./telegram-markdown";

const TELEGRAM_API = "https://api.telegram.org";
const DEFAULT_LONG_POLL_SECONDS = 30;
/** Time beyond the long poll that one request may take. */
const REQUEST_SLACK_MS = 15_000;
/** The deadline of one "typing" mark: it is gone in about 5 seconds, so a late one is worth nothing. */
const TYPING_TIMEOUT_MS = 10_000;
const TOKEN_FORMAT = /^\d+:[\w-]+$/;
const SENDER_FORMAT = /^\d+$/;
/** A `file_path` Telegram returns: folders and a name, nothing that climbs out of `/file/bot<token>/`. */
const FILE_PATH_FORMAT = /^[\w-]+(?:\/[\w.-]+)*$/;
const UPDATES = ["message", "callback_query"];
/** The most characters `sendMessage` takes in one text. */
const MAX_TEXT = 4096;
/** The most commands a bot's menu holds. */
const MAX_COMMANDS = 100;
/** The largest picture `sendPhoto` takes, and the types it takes (others go as documents). */
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const PHOTO_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
/** The largest file a bot may send. */
const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;
/** An upload of tens of MB takes longer than the usual request. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
/** `/name`, `/name@bot`, `/name args`: what a command in a direct chat looks like. */
const COMMAND_FORMAT = /^\/(\w{1,32})(?:@\w+)?(?:\s([\s\S]*))?$/;

export interface TelegramOptions {
  /** Seconds Telegram holds an empty `getUpdates` open; 0 answers at once. */
  longPollSeconds?: number | undefined;
  /** Test only: another server in place of Telegram's. */
  apiBase?: string | undefined;
}

interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    from?: TelegramUser;
    chat: { type: string };
    text?: string;
    caption?: string;
    /** The same picture in several sizes. */
    photo?: {
      file_id: string;
      file_size?: number;
      width: number;
      height: number;
    }[];
    /** A file sent as a file: a picture when its `mime_type` says so. */
    document?: {
      file_id: string;
      file_name?: string;
      mime_type?: string;
      file_size?: number;
    };
  };
  callback_query?: {
    id: string;
    from: TelegramUser;
    data?: string;
    message?: { message_id: number; chat: { type: string } };
  };
}

/** A Bot API answer that says no (the part of `call` that is not auth, conflict or rate limit). */
class TelegramApiError extends Error {
  readonly code: number;

  constructor(message: string, code: number) {
    super(message);
    this.name = "TelegramApiError";
    this.code = code;
  }
}

interface TelegramFile {
  file_path?: string;
  file_size?: number;
}

/** `getChat` of a person who wrote to the bot: how they call themselves. */
interface TelegramChat {
  first_name?: string;
  last_name?: string;
  username?: string;
}

/** `getUserProfilePhotos`: the person's pictures, newest first, each in several sizes. */
interface TelegramProfilePhotos {
  photos: { file_id: string; file_size?: number }[][];
}

interface TelegramReply {
  ok: boolean;
  result?: unknown;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

export function createTelegramAdapter(
  options: TelegramOptions = {},
): ChannelAdapter {
  const longPollSeconds = options.longPollSeconds ?? DEFAULT_LONG_POLL_SECONDS;
  const api = options.apiBase ?? TELEGRAM_API;
  return {
    platform: "telegram",
    name: "Telegram",
    maxText: MAX_TEXT,
    maxCommands: MAX_COMMANDS,
    pieces: (text, lead, max) =>
      markdownPieces(text, lead === "" ? "" : escapeMarkdown(lead), max),
    parseToken: (raw) => {
      const token = raw.trim();
      // The message never repeats the token.
      if (!TOKEN_FORMAT.test(token))
        throw new Error(
          "The token is not a Telegram bot token (expected 123456:ABC...)",
        );
      return token;
    },
    parseSender: (raw) => {
      const id = raw.trim();
      if (!SENDER_FORMAT.test(id))
        throw new Error(
          `Sender "${id}" is not a Telegram user id (digits only)`,
        );
      return id;
    },
    // Telegram lists a person's profile pictures, each in several sizes, smallest first. The
    // smallest is what a small face needs; profile pictures are JPEG.
    avatar: async ({ token, http, senderId, maxBytes }) => {
      const { photos } = await call<TelegramProfilePhotos>(
        http,
        api,
        token,
        "getUserProfilePhotos",
        { user_id: Number(senderId), limit: 1 },
      );
      const smallest = photos[0]?.[0];
      if (smallest === undefined) return undefined;
      const bytes = await download(http, api, token, {
        fileId: smallest.file_id,
        size: smallest.file_size,
      })(maxBytes);
      return { contentType: "image/jpeg", bytes };
    },
    // `getChat` knows a person only once they have written to the bot. Their name is the first and
    // last name, else the @username.
    displayName: async ({ token, http, senderId }) => {
      const chat = await call<TelegramChat>(http, api, token, "getChat", {
        chat_id: Number(senderId),
      }).catch((error: unknown) => {
        // A person who never wrote to the bot is not an error, only a name it cannot know.
        if (
          error instanceof TelegramApiError &&
          error.code === 400 &&
          /chat not found/i.test(error.message)
        )
          return undefined;
        throw error;
      });
      if (chat === undefined) return undefined;
      const name = [chat.first_name, chat.last_name]
        .filter((part) => part !== undefined && part !== "")
        .join(" ");
      if (name !== "") return name;
      return chat.username === undefined || chat.username === ""
        ? undefined
        : `@${chat.username}`;
    },
    open: async ({ token, http, warn }) => {
      const me = await call<TelegramUser>(http, api, token, "getMe", {});
      return {
        kind: "poll",
        baseline: async () => {
          // Offset -1 returns the newest update and forgets the older ones: the backlog is dropped.
          const updates = await call<TelegramUpdate[]>(
            http,
            api,
            token,
            "getUpdates",
            { offset: -1, timeout: 0, allowed_updates: UPDATES },
          );
          const last = updates.at(-1);
          // Offset 0 reads whatever waits, so "0" is a position too: nothing was waiting.
          return last === undefined ? "0" : String(last.update_id + 1);
        },
        poll: async (cursor): Promise<ChannelPoll> => {
          const updates = await call<TelegramUpdate[]>(
            http,
            api,
            token,
            "getUpdates",
            {
              offset: Number(cursor),
              timeout: longPollSeconds,
              allowed_updates: UPDATES,
            },
            longPollSeconds * 1000 + REQUEST_SLACK_MS,
          );
          const events: ChannelEvent[] = [];
          let next = cursor;
          for (const update of updates) {
            next = String(update.update_id + 1);
            const event = eventOf(update, me.id, (image) =>
              download(http, api, token, image),
            );
            if (event !== undefined) events.push(event);
          }
          return { events, cursor: next };
        },
        setCommands: async (commands: readonly ChannelCommand[]) => {
          await call<boolean>(http, api, token, "setMyCommands", {
            commands: commands.map(({ name, description }) => ({
              command: name,
              description,
            })),
          });
        },
        send: async (to, text, buttons) => {
          const rest = {
            chat_id: Number(to),
            ...(buttons === undefined || buttons.length === 0
              ? {}
              : { reply_markup: { inline_keyboard: keyboardOf(buttons) } }),
          };
          // The text is Markdown. It goes as Telegram's HTML; a text that is too long once tagged,
          // or that Telegram cannot read as HTML, goes as it was written, with no parse mode.
          const html = toTelegramHtml(text);
          if (html.length <= MAX_TEXT) {
            try {
              await call<unknown>(http, api, token, "sendMessage", {
                ...rest,
                text: html,
                parse_mode: "HTML",
              });
              return;
            } catch (error) {
              if (!(error instanceof TelegramApiError && isEntityError(error)))
                throw error;
              warn(
                `Telegram could not read a message as HTML (${error.message}); sent it as plain text`,
              );
            }
          }
          await call<unknown>(http, api, token, "sendMessage", {
            ...rest,
            text,
          });
        },
        sendFile: async (to, file, caption) => {
          const size = file.bytes.byteLength;
          if (size > MAX_DOCUMENT_BYTES)
            throw new Error(
              `${Math.ceil(size / (1024 * 1024))} MB is over the ${MAX_DOCUMENT_BYTES / (1024 * 1024)} MB Telegram takes from a bot`,
            );
          const upload = (field: "photo" | "document") => {
            const form = new FormData();
            form.append("chat_id", to);
            if (caption !== "") form.append("caption", caption);
            form.append(
              field,
              new Blob([file.bytes], { type: file.contentType }),
              file.name,
            );
            return form;
          };
          if (PHOTO_TYPES.has(file.contentType) && size <= MAX_PHOTO_BYTES) {
            try {
              await call<unknown>(
                http,
                api,
                token,
                "sendPhoto",
                upload("photo"),
                UPLOAD_TIMEOUT_MS,
              );
              return;
            } catch (error) {
              if (!(error instanceof TelegramApiError && error.code === 400))
                throw error;
              warn(
                `Telegram would not take a file as a photo (${error.message}); sent it as a document`,
              );
            }
          }
          await call<unknown>(
            http,
            api,
            token,
            "sendDocument",
            upload("document"),
            UPLOAD_TIMEOUT_MS,
          );
        },
        answer: async (callbackId, text) => {
          await call<boolean>(http, api, token, "answerCallbackQuery", {
            callback_query_id: callbackId,
            ...(text === undefined ? {} : { text }),
          });
        },
        clearButtons: async (to, messageRef) => {
          await call<unknown>(http, api, token, "editMessageReplyMarkup", {
            chat_id: Number(to),
            message_id: Number(messageRef),
            reply_markup: { inline_keyboard: [] },
          });
        },
        // The mark fades after about 5 seconds, so there is nothing to take away.
        typing: async (to) => {
          await call<boolean>(
            http,
            api,
            token,
            "sendChatAction",
            { chat_id: Number(to), action: "typing" },
            TYPING_TIMEOUT_MS,
          );
        },
      };
    },
  };
}

/** Telegram's 400 for markup it cannot parse (its words: "can't parse entities"). */
function isEntityError(error: TelegramApiError): boolean {
  return error.code === 400 && /can't parse entities/i.test(error.message);
}

/** What `download` needs to fetch one picture. */
interface TelegramImage {
  fileId: string;
  size: number | undefined;
}

function keyboardOf(
  buttons: readonly (readonly ChannelButton[])[],
): { text: string; callback_data: string }[][] {
  return buttons.map((row) =>
    row.map((button) => ({ text: button.label, callback_data: button.data })),
  );
}

/** What an update is to a channel, or undefined when it is not from a person in a direct chat. */
function eventOf(
  update: TelegramUpdate,
  botId: number,
  fetchImage: (
    image: TelegramImage,
  ) => (maxBytes: number) => Promise<Uint8Array>,
): ChannelEvent | undefined {
  return update.callback_query === undefined
    ? messageOf(update, botId, fetchImage)
    : callbackOf(update, botId);
}

function callbackOf(
  update: TelegramUpdate,
  botId: number,
): ChannelCallback | undefined {
  const query = update.callback_query;
  if (query?.data === undefined || query.message === undefined)
    return undefined;
  if (query.message.chat.type !== "private") return undefined;
  if (query.from.is_bot === true || query.from.id === botId) return undefined;
  return {
    kind: "callback",
    id: String(update.update_id),
    cursor: String(update.update_id + 1),
    senderId: String(query.from.id),
    callbackId: query.id,
    data: query.data,
    messageRef: String(query.message.message_id),
  };
}

/** The message of an update, or undefined when it is not a direct text or picture message a person sent. */
function messageOf(
  update: TelegramUpdate,
  botId: number,
  fetchImage: (
    image: TelegramImage,
  ) => (maxBytes: number) => Promise<Uint8Array>,
): ChannelMessage | undefined {
  const message = update.message;
  if (message?.from === undefined) return undefined;
  if (message.chat.type !== "private") return undefined;
  if (message.from.is_bot === true || message.from.id === botId)
    return undefined;
  const images = imagesOf(message, fetchImage);
  // A caption is the picture's text; on anything else (a video's, say) it is not read.
  if (message.text === undefined && images.length === 0) return undefined;
  const command =
    message.text === undefined ? null : COMMAND_FORMAT.exec(message.text);
  return {
    kind: "message",
    id: String(update.update_id),
    cursor: String(update.update_id + 1),
    senderId: String(message.from.id),
    senderName: nameOf(message.from),
    text: message.text ?? message.caption ?? "",
    ...(images.length === 0 ? {} : { images }),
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

/** The picture a message holds: a photo (its largest size), or a file whose type is an image. */
function imagesOf(
  message: NonNullable<TelegramUpdate["message"]>,
  fetchImage: (
    image: TelegramImage,
  ) => (maxBytes: number) => Promise<Uint8Array>,
): ChannelImage[] {
  const { photo, document } = message;
  if (photo !== undefined && photo.length > 0) {
    const largest = photo.reduce((best, size) =>
      size.width * size.height > best.width * best.height ? size : best,
    );
    // Telegram turns every photo it is sent into a JPEG.
    return [
      {
        name: "photo.jpg",
        contentType: "image/jpeg",
        download: fetchImage({
          fileId: largest.file_id,
          size: largest.file_size,
        }),
      },
    ];
  }
  if (document?.mime_type?.startsWith("image/") === true)
    return [
      {
        name: document.file_name ?? "image",
        contentType: document.mime_type,
        download: fetchImage({
          fileId: document.file_id,
          size: document.file_size,
        }),
      },
    ];
  return [];
}

/** `download` of one picture: `getFile`, then the bytes. The messages it throws hold no URL. */
function download(
  http: ChannelHttp,
  api: string,
  token: string,
  image: TelegramImage,
): (maxBytes: number) => Promise<Uint8Array> {
  return async (maxBytes) => {
    const tooLarge = new ChannelFileUnavailableError(
      `image not saved: over the ${Math.floor(maxBytes / (1024 * 1024))} MB the host keeps`,
    );
    if (image.size !== undefined && image.size > maxBytes) throw tooLarge;
    let file: TelegramFile;
    try {
      file = await call<TelegramFile>(http, api, token, "getFile", {
        file_id: image.fileId,
      });
    } catch (error) {
      // A 400 is Telegram refusing this file for good (over 20 MB: "file is too big"): no retry helps.
      if (error instanceof TelegramApiError && error.code === 400)
        throw new ChannelFileUnavailableError(
          /file is too big/i.test(error.message)
            ? "image not saved: Telegram does not hand over files over 20 MB"
            : "image not saved: Telegram would not give the file",
        );
      throw error;
    }
    if (file.file_size !== undefined && file.file_size > maxBytes)
      throw tooLarge;
    if (file.file_path === undefined || !FILE_PATH_FORMAT.test(file.file_path))
      throw new ChannelFileUnavailableError(
        "image not saved: Telegram gave no usable path for the file",
      );
    const response = await http(`${api}/file/bot${token}/${file.file_path}`, {
      method: "GET",
      maxBytes,
    });
    if (response.status >= 400 && response.status < 500)
      throw new ChannelFileUnavailableError(
        "image not saved: Telegram would not give the file",
      );
    if (response.status !== 200)
      throw new Error(
        `Telegram file download failed (HTTP ${response.status})`,
      );
    if (response.bytes.byteLength > maxBytes) throw tooLarge;
    if (response.bytes.byteLength === 0)
      throw new ChannelFileUnavailableError(
        "image not saved: Telegram sent an empty file",
      );
    return response.bytes;
  };
}

function nameOf(person: TelegramUser): string {
  const full = [person.first_name, person.last_name]
    .filter((part) => part !== undefined && part !== "")
    .join(" ");
  return full !== "" ? full : (person.username ?? "");
}

/** A form as the request sends it: its bytes, and the `content-type` that holds their boundary. */
async function multipart(
  form: FormData,
): Promise<{ headers: Record<string, string>; body: Uint8Array }> {
  const request = new Request("http://form.invalid", {
    method: "POST",
    body: form,
  });
  return {
    headers: { "content-type": request.headers.get("content-type")! },
    body: new Uint8Array(await request.arrayBuffer()),
  };
}

/** One Bot API call. Errors never carry the URL, which holds the token. */
async function call<T>(
  http: ChannelHttp,
  api: string,
  token: string,
  method: string,
  params: Record<string, unknown> | FormData,
  timeoutMs?: number,
): Promise<T> {
  const request =
    params instanceof FormData
      ? await multipart(params)
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(params),
        };
  const response = await http(`${api}/bot${token}/${method}`, {
    method: "POST",
    ...request,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  let reply: TelegramReply;
  try {
    reply = JSON.parse(response.text) as TelegramReply;
  } catch {
    throw new Error(
      `Telegram ${method} returned an unreadable response (HTTP ${response.status})`,
    );
  }
  if (reply.ok) return reply.result as T;
  const code = reply.error_code ?? response.status;
  if (code === 401)
    throw new ChannelAuthError(
      "Telegram rejected the bot token (401 Unauthorized); enter the token again",
    );
  if (code === 409)
    throw new ChannelConflictError(
      "Telegram says another process is reading this bot's messages (409 Conflict); stop it, or delete the bot's webhook",
    );
  if (code === 429)
    throw new ChannelRateLimitedError(
      (reply.parameters?.retry_after ?? 1) * 1000,
    );
  throw new TelegramApiError(
    `Telegram ${method} failed (${code}): ${reply.description ?? "no description"}`,
    code,
  );
}

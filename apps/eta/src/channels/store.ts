import type {
  ChannelLanguage,
  ChannelPlatform,
  ChannelTargetInput,
} from "@eta/client-contracts";
/**
 * The `channel` table: one row per chat-platform account. The token is sealed under the host's key
 * (`../secret`) in the row, so removing a row removes the token with it, and nothing here returns
 * it except `token()`, which the poller alone calls.
 */
import type { Database } from "bun:sqlite";
import type { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { seal, unseal } from "../secret";

/** Where a channel writes: a group by its id, or Captain's own conversation (never stored as an id). */
export type StoredTarget = ChannelTargetInput;

export interface ChannelRecord {
  id: string;
  platform: ChannelPlatform;
  name: string;
  target: StoredTarget;
  language: ChannelLanguage;
  allowedSenders: string[];
  /** The names the user gave to some of `allowedSenders`, by id; the rest have none. */
  senderNames: Record<string, string>;
  /** The gateway address the token goes with (WeChat); null for a platform with one address. */
  baseUrl: string | null;
  /** What is said in the conversation the channel writes into also goes to every sender on the list. */
  mirror: boolean;
  enabled: boolean;
  /** The platform's read position; null until enabling has dropped the backlog. */
  cursor: string | null;
  lastMessageAt: number | null;
  droppedCount: number;
  createdAt: number;
  updatedAt: number;
}

interface Row {
  id: string;
  platform: string;
  name: string;
  target_kind: string;
  target_group_id: string | null;
  language: string;
  allowed_senders: string;
  sender_names: string;
  base_url: string | null;
  mirror: number;
  enabled: number;
  cursor: string | null;
  last_message_at: number | null;
  dropped_count: number;
  created_at: number;
  updated_at: number;
}

const COLUMNS = `id, platform, name, target_kind, target_group_id, language, allowed_senders, sender_names, base_url, mirror, enabled, cursor,
  last_message_at, dropped_count, created_at, updated_at`;

const recordOf = (row: Row): ChannelRecord => ({
  id: row.id,
  platform: row.platform as ChannelPlatform,
  name: row.name,
  target:
    row.target_kind === "group"
      ? { kind: "group", id: row.target_group_id! }
      : { kind: "captain" },
  language: row.language as ChannelLanguage,
  allowedSenders: JSON.parse(row.allowed_senders) as string[],
  senderNames: JSON.parse(row.sender_names) as Record<string, string>,
  baseUrl: row.base_url,
  mirror: row.mirror === 1,
  enabled: row.enabled === 1,
  cursor: row.cursor,
  lastMessageAt: row.last_message_at,
  droppedCount: row.dropped_count,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export class ChannelStore {
  readonly #db: Database;
  readonly #key: Buffer;
  readonly #now: () => number;

  constructor(db: Database, key: Buffer, now: () => number = Date.now) {
    this.#db = db;
    this.#key = key;
    this.#now = now;
  }

  /** Oldest first. */
  list(): ChannelRecord[] {
    return this.#db
      .query<Row, []>(`SELECT ${COLUMNS} FROM channel ORDER BY created_at, id`)
      .all()
      .map(recordOf);
  }

  get(id: string): ChannelRecord | undefined {
    const row = this.#db
      .query<Row, [string]>(`SELECT ${COLUMNS} FROM channel WHERE id = ?`)
      .get(id);
    return row === null ? undefined : recordOf(row);
  }

  create(input: {
    platform: ChannelPlatform;
    name: string;
    token: string;
    allowedSenders: readonly string[];
    senderNames: Readonly<Record<string, string>>;
    target: StoredTarget;
    language: ChannelLanguage;
    baseUrl?: string | undefined;
    mirror: boolean;
    enabled: boolean;
  }): ChannelRecord {
    const id = randomUUID();
    const now = this.#now();
    this.#db
      .query(
        `INSERT INTO channel (id, platform, name, target_kind, target_group_id, language, allowed_senders, sender_names, base_url, mirror, enabled, secret, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.platform,
        input.name,
        input.target.kind,
        input.target.kind === "group" ? input.target.id : null,
        input.language,
        JSON.stringify(input.allowedSenders),
        JSON.stringify(input.senderNames),
        input.baseUrl ?? null,
        input.mirror ? 1 : 0,
        input.enabled ? 1 : 0,
        seal(this.#key, input.token),
        now,
        now,
      );
    return this.get(id)!;
  }

  /** What changed in `patch` is written; a new `token` or `baseUrl`, or an enabling, also forgets the read position. */
  update(
    id: string,
    patch: {
      name?: string | undefined;
      token?: string | undefined;
      allowedSenders?: readonly string[] | undefined;
      senderNames?: Readonly<Record<string, string>> | undefined;
      target?: StoredTarget | undefined;
      language?: ChannelLanguage | undefined;
      baseUrl?: string | undefined;
      mirror?: boolean | undefined;
      enabled?: boolean | undefined;
    },
  ): ChannelRecord | undefined {
    const current = this.get(id);
    if (current === undefined) return undefined;
    const forget =
      patch.token !== undefined ||
      patch.baseUrl !== undefined ||
      patch.enabled === true;
    const target = patch.target ?? current.target;
    this.#db
      .query(
        `UPDATE channel SET name = ?, allowed_senders = ?, sender_names = ?, target_kind = ?, target_group_id = ?, language = ?, base_url = ?, mirror = ?, enabled = ?, cursor = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? current.name,
        JSON.stringify(patch.allowedSenders ?? current.allowedSenders),
        JSON.stringify(patch.senderNames ?? current.senderNames),
        target.kind,
        target.kind === "group" ? target.id : null,
        patch.language ?? current.language,
        patch.baseUrl ?? current.baseUrl,
        (patch.mirror ?? current.mirror) ? 1 : 0,
        (patch.enabled ?? current.enabled) ? 1 : 0,
        forget ? null : current.cursor,
        this.#now(),
        id,
      );
    if (patch.token !== undefined)
      this.#db
        .query("UPDATE channel SET secret = ? WHERE id = ?")
        .run(seal(this.#key, patch.token), id);
    return this.get(id);
  }

  delete(id: string): void {
    this.#db.query("DELETE FROM channel WHERE id = ?").run(id);
  }

  /** The token, or `undefined` when it does not open under this host's key. */
  token(id: string): string | undefined {
    const row = this.#db
      .query<{ secret: Uint8Array }, [string]>(
        "SELECT secret FROM channel WHERE id = ?",
      )
      .get(id);
    return row === null ? undefined : unseal(this.#key, row.secret);
  }

  setCursor(id: string, cursor: string): void {
    this.#db
      .query("UPDATE channel SET cursor = ? WHERE id = ?")
      .run(cursor, id);
  }

  /** A message was written into the conversation; the read position moves past it in the same write. */
  recordMessage(id: string, cursor: string): void {
    this.#db
      .query("UPDATE channel SET cursor = ?, last_message_at = ? WHERE id = ?")
      .run(cursor, this.#now(), id);
  }

  /** A message from a sender not on the list was dropped; the read position moves past it. */
  recordDropped(id: string, cursor: string): void {
    this.#db
      .query(
        "UPDATE channel SET cursor = ?, dropped_count = dropped_count + 1 WHERE id = ?",
      )
      .run(cursor, id);
  }
}

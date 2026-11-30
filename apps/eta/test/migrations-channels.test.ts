/**
 * 0069: the `channel` table is added, with a language (English by default), a gateway address, the names
 * given to its senders and a mirror switch (off by default). On an empty database it is made and starts empty; on a
 * database that already holds data (a conversation, a setting) nothing that was there changes, and
 * a channel row can be written and read back with its defaults.
 */
import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyMigrations,
  databasePath,
  loadMigrations,
  openDatabase,
} from "../src/db";
import { tempDir } from "./support/host";

const NEWEST = "0069-channels";
const ALL = loadMigrations().filter((migration) => migration.id <= NEWEST);
const BEFORE = ALL.filter((migration) => migration.id < NEWEST);

const open: Database[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

async function database(): Promise<Database> {
  const db = openDatabase(databasePath(join(await tempDir(), "eta.sqlite")));
  open.push(db);
  return db;
}

describe("0069 channels", () => {
  it("makes the table on an empty database", async () => {
    const db = await database();
    expect(applyMigrations(db, ALL).at(-1)).toBe(NEWEST);
    expect(db.query("SELECT COUNT(*) AS n FROM channel").get()).toEqual({
      n: 0,
    });
  });

  it("adds it to a database that holds data, and leaves the data alone", async () => {
    const db = await database();
    applyMigrations(db, BEFORE);
    const now = Date.now();
    db.query(
      "INSERT INTO setting (key, value, updated_at) VALUES ('k', '\"v\"', ?)",
    ).run(now);
    expect(applyMigrations(db, ALL)).toEqual([NEWEST]);
    expect(db.query("SELECT key, value FROM setting").all()).toEqual([
      { key: "k", value: '"v"' },
    ]);
    db.query(
      "INSERT INTO channel (id, platform, name, target_kind, allowed_senders, secret, created_at, updated_at) VALUES ('c', 'telegram', 'Bot', 'captain', '[]', x'00', ?, ?)",
    ).run(now, now);
    expect(
      db
        .query(
          "SELECT target_kind, target_group_id, enabled, cursor, last_message_at, dropped_count FROM channel",
        )
        .get(),
    ).toEqual({
      target_kind: "captain",
      target_group_id: null,
      enabled: 0,
      cursor: null,
      last_message_at: null,
      dropped_count: 0,
    });
  });

  it("keeps a group target to a group id and a Captain target to none", async () => {
    const db = await database();
    applyMigrations(db, ALL);
    const now = Date.now();
    const insert = (kind: string, group: string | null) =>
      db
        .query(
          "INSERT INTO channel (id, platform, name, target_kind, target_group_id, allowed_senders, secret, created_at, updated_at) VALUES (?, 'telegram', 'Bot', ?, ?, '[]', x'00', ?, ?)",
        )
        .run(`c-${kind}-${group}`, kind, group, now, now);
    insert("group", "g1");
    insert("captain", null);
    expect(() => insert("group", null)).toThrow(/CHECK/);
    expect(() => insert("captain", "g1")).toThrow(/CHECK/);
    expect(() => insert("room", null)).toThrow(/CHECK/);
  });

  it("is not applied twice", async () => {
    const db = await database();
    applyMigrations(db, ALL);
    expect(applyMigrations(db, ALL)).toEqual([]);
  });
});

describe("0069 channel columns", () => {
  const insert = (
    db: Database,
    id: string,
    columns: { language?: string; baseUrl?: string } = {},
  ) => {
    const now = Date.now();
    const { language, baseUrl } = columns;
    const names = ["id", "platform", "name", "target_kind", "allowed_senders"];
    const values: (string | number)[] = [
      id,
      "telegram",
      "Bot",
      "captain",
      "[]",
    ];
    if (language !== undefined) {
      names.push("language");
      values.push(language);
    }
    if (baseUrl !== undefined) {
      names.push("base_url");
      values.push(baseUrl);
    }
    names.push("secret", "created_at", "updated_at");
    return db
      .query(
        `INSERT INTO channel (${names.join(", ")}) VALUES (${names.map((name) => (name === "secret" ? "x'00'" : "?")).join(", ")})`,
      )
      .run(...values, now, now);
  };

  it("gives a channel written with none of them English, no address, no sender names and no mirroring", async () => {
    const db = await database();
    applyMigrations(db, ALL);
    insert(db, "c");
    expect(
      db
        .query(
          "SELECT language, base_url, sender_names, mirror FROM channel WHERE id = 'c'",
        )
        .get(),
    ).toEqual({
      language: "en",
      base_url: null,
      sender_names: "{}",
      mirror: 0,
    });
  });

  it("holds Chinese or English and nothing else", async () => {
    const db = await database();
    applyMigrations(db, ALL);
    insert(db, "zh", { language: "zh" });
    insert(db, "en", { language: "en" });
    expect(() => insert(db, "fr", { language: "fr" })).toThrow(/CHECK/);
    expect(() => insert(db, "empty", { language: "" })).toThrow(/CHECK/);
  });

  it("keeps the address of a channel, as it was written", async () => {
    const db = await database();
    applyMigrations(db, ALL);
    insert(db, "wx", { baseUrl: "https://ilinkai.weixin.qq.com" });
    expect(
      db.query("SELECT base_url FROM channel WHERE id = 'wx'").get(),
    ).toEqual({
      base_url: "https://ilinkai.weixin.qq.com",
    });
  });

  it("holds 0 or 1 for mirroring", async () => {
    const db = await database();
    applyMigrations(db, ALL);
    insert(db, "c");
    db.query("UPDATE channel SET mirror = 1 WHERE id = 'c'").run();
    expect(() =>
      db.query("UPDATE channel SET mirror = 2 WHERE id = 'c'").run(),
    ).toThrow(/CHECK/);
  });
});

-- Channels: a chat-platform account (a Telegram bot, a WeChat account) whose direct messages are
-- written into a group, or into Captain's own conversation. `secret` is the account's token sealed
-- under the host's key (`../secret`), never stored or returned in the clear. `target_kind` 'group'
-- names the group in `target_group_id` (a conversation id; no foreign key, a group that is gone is the
-- channel's `target_unavailable`); 'captain' keeps no id, Captain's conversation is looked up when a
-- message arrives. `cursor` is the platform's read position (Telegram's next update offset); NULL
-- until the first enable has dropped the backlog.
-- `language`: the words eta sends to the chat platform on its own (the prompts for a task draft or a
-- question, the replies to /help and /pending, the command menu) are `zh` or `en`.
-- `base_url`: the gateway address, for a platform whose token only works at the address it was issued
-- for (WeChat: the `baseurl` the QR login returns). NULL for the platforms that have one address
-- (Telegram). Not a secret, so it is a plain column; the token stays sealed in `secret`.
-- `sender_names`: the names the user gave to some of `allowed_senders`, a JSON object
-- { senderId: name }. Only what the user typed is here; a name the platform gives is asked for, never
-- saved.
-- `mirror`: 1 when what is said in the conversation the channel writes into also goes to every sender
-- on its list (an agent's words and files, what Captain posts, and what the user says in eta or in
-- another channel); 0 (off) by default.

CREATE TABLE channel (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_group_id TEXT,
  allowed_senders TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  secret BLOB NOT NULL,
  cursor TEXT,
  last_message_at INTEGER,
  dropped_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('zh', 'en')),
  base_url TEXT,
  sender_names TEXT NOT NULL DEFAULT '{}',
  mirror INTEGER NOT NULL DEFAULT 0 CHECK (mirror IN (0, 1)),
  CHECK (
    (target_kind = 'group' AND target_group_id IS NOT NULL)
    OR (target_kind = 'captain' AND target_group_id IS NULL)
  )
);

-- Migration: word/phrase triggers, managed per group through a Telegram
-- Mini App (see src/handlers/triggers-api.ts, src/lib/triggers.ts).
--
-- Run once, manually, against a live database:
--   npx wrangler d1 execute neurocasper-db --remote --file=./migrations/016_add_triggers.sql
--
-- Additive, safe with real data: a brand-new table, empty until an owner
-- actually adds a trigger through the Mini App -- nothing changes for any
-- existing chat on its own.

CREATE TABLE IF NOT EXISTS triggers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id     INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  trigger_text   TEXT NOT NULL,
  -- 'exact'    -- the WHOLE message (trimmed, case-insensitive) must equal trigger_text.
  -- 'contains' -- trigger_text must appear somewhere in the message as a
  --               standalone word/phrase (see messageContainsTriggerWord
  --               in src/lib/triggers.ts for why this isn't a raw
  --               substring check -- Cyrillic text needs its own word-
  --               boundary logic, plain regex \b doesn't recognize
  --               Cyrillic letters as word characters).
  match_mode     TEXT NOT NULL CHECK (match_mode IN ('exact', 'contains')),
  response_text  TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_triggers_channel_id ON triggers(channel_id);

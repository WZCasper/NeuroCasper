-- Migration: allow kind = 'short' in posts and post_claims.
--
-- This is the ACTUAL reason Shorts notifications never went out after the
-- previous update: posts.kind and post_claims.kind both had
-- `CHECK (kind IN ('live','video'))` -- 'short' was added to the
-- TypeScript PostKind type and to every place that decides and uses it,
-- but this CHECK constraint itself was missed. Every attempt to actually
-- write a kind='short' row was silently rejected by SQLite at the
-- database level, so no Shorts post (and no post_claims row for one) was
-- ever created -- this has nothing to do with the Shorts-detection logic
-- itself, which was working correctly the whole time.
--
-- Run once, manually, against a live database:
--   npx wrangler d1 execute neurocasper-db --remote --file=./migrations/018_widen_kind_check_for_shorts.sql
--
-- SQLite has no `ALTER TABLE ... DROP/ADD CONSTRAINT` -- the only way to
-- change an existing CHECK constraint is to rename the table out of the
-- way, create a new one under the original name with the updated CHECK,
-- copy every row across preserving its original id, then drop the
-- renamed-away original. This is NOT a routine "rename, recreate, drop"
-- for the posts half, though: migrations/001_add_kick.sql's own (long,
-- hard-won) comment explains exactly why -- post_platforms.post_id
-- REFERENCES posts(id) ON DELETE CASCADE, and SQLite rewrites that
-- reference, in place, the instant `ALTER TABLE posts RENAME TO
-- posts_old` runs, whether or not post_platforms has been touched yet.
-- The later `DROP TABLE posts_old` then fires that CASCADE for real --
-- not an error, an actual enforced delete -- wiping every row in
-- whatever table currently holds that rewritten reference. The fix is
-- the same one already proven in migration 001: copy post_platforms out
-- to a plain, constraint-free staging table and drop the real
-- post_platforms BEFORE posts is renamed at all, so there is nothing left
-- for that CASCADE to find and empty once posts_old is dropped.
--
-- post_claims needs the same CHECK widened, but nothing anywhere
-- REFERENCES post_claims (confirmed: grep schema.sql for
-- "REFERENCES post_claims" returns nothing), so its own rename/recreate
-- below needs none of the staging dance posts does.
PRAGMA foreign_keys = ON;

-- --- posts (+ post_platforms, staged around it; see the long comment above) ---

CREATE TABLE _staging_post_platforms AS SELECT * FROM post_platforms;
DROP TABLE post_platforms;

ALTER TABLE posts RENAME TO posts_old;

CREATE TABLE posts (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  streamer_id          INTEGER NOT NULL REFERENCES streamers(id) ON DELETE CASCADE,
  channel_id           INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  kind                 TEXT NOT NULL CHECK (kind IN ('live','video','short')),
  telegram_chat_id     INTEGER NOT NULL,
  telegram_message_id  INTEGER NOT NULL,
  is_open              INTEGER NOT NULL DEFAULT 1,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at            TEXT
);

INSERT INTO posts (
  id, streamer_id, channel_id, kind, telegram_chat_id, telegram_message_id,
  is_open, created_at, closed_at
)
SELECT
  id, streamer_id, channel_id, kind, telegram_chat_id, telegram_message_id,
  is_open, created_at, closed_at
FROM posts_old;

DROP TABLE posts_old;

CREATE INDEX idx_posts_streamer_open ON posts(streamer_id, kind, is_open);

-- Same partial-unique-index definition as schema.sql -- only ever matches
-- kind='live' rows, so widening the CHECK to also allow 'short' doesn't
-- change what this index does or protects.
CREATE UNIQUE INDEX idx_posts_one_open_live_per_streamer
  ON posts(streamer_id) WHERE kind = 'live' AND is_open = 1;

-- Now that the new posts exists under its real name, rebuild
-- post_platforms pointed at it and refill it from the staging copy.
CREATE TABLE post_platforms (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id             INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  social_account_id   INTEGER NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
  platform            TEXT NOT NULL,
  content_id          TEXT,
  url                 TEXT NOT NULL,
  ended               INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(post_id, social_account_id)
);

INSERT INTO post_platforms (
  id, post_id, social_account_id, platform, content_id, url, ended, created_at
)
SELECT
  id, post_id, social_account_id, platform, content_id, url, ended, created_at
FROM _staging_post_platforms;

DROP TABLE _staging_post_platforms;

CREATE INDEX idx_post_platforms_post ON post_platforms(post_id, ended);
CREATE INDEX idx_post_platforms_acct ON post_platforms(social_account_id, ended);

-- --- post_claims (nothing references this table, so no staging needed) ---

ALTER TABLE post_claims RENAME TO post_claims_old;

CREATE TABLE post_claims (
  streamer_id  INTEGER NOT NULL REFERENCES streamers(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('live','video','short')),
  claimed_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (streamer_id, kind)
);

INSERT INTO post_claims (streamer_id, kind, claimed_at)
SELECT streamer_id, kind, claimed_at
FROM post_claims_old;

DROP TABLE post_claims_old;

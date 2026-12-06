-- Migration: own notification text for YouTube Shorts (PostKind 'short'),
-- separate from video_message_template (migration 014) and
-- message_template (live). See src/lib/publish.ts's buildCaption and
-- src/lib/youtube.ts's checkIsShort.
--
-- Run once, manually, against a live database:
--   npx wrangler d1 execute neurocasper-db --remote --file=./migrations/017_add_shorts_message_template.sql
--
-- NOT NULL with a constant DEFAULT is fine as an ADD COLUMN in SQLite/D1
-- (unlike some other databases) -- every existing row gets '{title}'
-- immediately, same default every other template already starts from.

ALTER TABLE channels ADD COLUMN shorts_message_template TEXT NOT NULL DEFAULT '{title}';

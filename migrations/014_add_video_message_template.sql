-- Migration: add channels.video_message_template, splitting the single
-- notification-text template into two -- "stream started" (the existing
-- message_template column, unchanged) and "new video" (this new column,
-- now actually used by src/lib/publish.ts's buildCaption). See schema.sql
-- for the full rationale.
--
-- Run once, manually, against a live database:
--   npx wrangler d1 execute neurocasper-db --remote --file=./migrations/014_add_video_message_template.sql
--
-- Purely additive: existing rows get the same default ('{title}') the
-- column declares for brand-new rows, so every channel keeps working --
-- new-video notifications use that default until the owner edits it via
-- /settings.

ALTER TABLE channels ADD COLUMN video_message_template TEXT NOT NULL DEFAULT '{title}';

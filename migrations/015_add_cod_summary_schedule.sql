-- Migration: per-channel configurable send time for the daily Call of
-- Duty summary (src/scheduled-cod-summary.ts), replacing the single
-- fixed "0 8 * * *" (08:00 UTC, same for every chat) cron.
--
-- Run once, manually, against a live database:
--   npx wrangler d1 execute neurocasper-db --remote --file=./migrations/015_add_cod_summary_schedule.sql
--
-- Additive, safe with real data: cod_summary_hour_msk defaults to NULL
-- (falls back to DEFAULT_COD_SUMMARY_HOUR_MSK = 23 in
-- src/scheduled-cod-summary.ts, exactly the "23:00 MSK" default asked
-- for), and cod_summary_last_sent_date defaults to NULL (meaning "never
-- sent yet") -- nothing changes for any existing chat until its owner
-- opens Call of Duty settings and picks a different hour.

ALTER TABLE channels ADD COLUMN cod_summary_hour_msk INTEGER;
ALTER TABLE channels ADD COLUMN cod_summary_last_sent_date TEXT;

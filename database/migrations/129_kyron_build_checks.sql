-- What the last read-only check of a Kyron build found (failed activities and
-- video parts), when it ran, and when Kyron's status message last changed, so
-- a stuck or failed build can be shown and fixed.
ALTER TABLE drafts
  ADD COLUMN IF NOT EXISTS kyron_problems JSONB,
  ADD COLUMN IF NOT EXISTS kyron_problems_checked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS status_message_changed_at TIMESTAMPTZ;

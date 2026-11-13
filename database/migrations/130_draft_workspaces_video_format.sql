-- The brand format of a draft's videos: the CPE or the Stevens template.
ALTER TABLE draft_workspaces
  ADD COLUMN IF NOT EXISTS video_format TEXT NOT NULL DEFAULT 'cpe'
    CHECK (video_format IN ('cpe', 'stevens'));

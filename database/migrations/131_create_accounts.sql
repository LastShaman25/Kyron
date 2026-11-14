CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (LENGTH(BTRIM(name)) BETWEEN 1 AND 80),
  email TEXT CHECK (email IS NULL OR LENGTH(email) <= 254),
  role TEXT NOT NULL CHECK (role IN ('admin', 'developer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  code_hash TEXT,
  code_set_at TIMESTAMPTZ,
  session_version INTEGER NOT NULL DEFAULT 1 CHECK (session_version >= 1),
  last_sign_in_at TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  record_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  record_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (id <> 'access-admin' OR (role = 'admin' AND status = 'active')),
  CHECK (id <> 'access-developer' OR role = 'developer'),
  CHECK (id NOT IN ('access-admin', 'access-developer') OR code_hash IS NULL)
);

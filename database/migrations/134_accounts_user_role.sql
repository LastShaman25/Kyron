ALTER TABLE accounts
  DROP CONSTRAINT IF EXISTS accounts_role_check,
  ADD CONSTRAINT accounts_role_check CHECK (role IN ('admin', 'developer', 'user'));

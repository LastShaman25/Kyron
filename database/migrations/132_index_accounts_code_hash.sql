CREATE UNIQUE INDEX IF NOT EXISTS accounts_code_hash_key
ON accounts (code_hash)
WHERE code_hash IS NOT NULL;

INSERT INTO accounts (id, name, email, role, created_by)
VALUES
  ('access-admin', 'CPE Admin', 'admin@cpe.localhost', 'admin', 'system'),
  ('access-developer', 'CPE Test', 'developer@cpe.localhost', 'developer', 'system')
ON CONFLICT (id) DO NOTHING;

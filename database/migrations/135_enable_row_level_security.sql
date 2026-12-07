-- Supabase serves every table in the public schema through its Data API
-- (PostgREST and GraphQL) to anyone with the project's anon key. Row-level
-- security with no policies closes that: the API roles see nothing. The app
-- connects as the tables' owner, which row-level security does not apply to,
-- so it is unaffected. Runs on every deploy, so tables added since are
-- covered from the next deploy on. One statement, as every migration here.
DO $$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', item.tablename);
  END LOOP;
END
$$;

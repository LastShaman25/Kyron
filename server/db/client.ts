import "server-only";

import { Pool } from "pg";

import { getDatabaseUrl } from "@/server/env";

import { createDatabase, type Database, poolConfig } from "./database";

export type { Database, DatabaseQuery } from "./database";

let database: Database | undefined;

// The app's Postgres (Supabase since Dec 2026), shared by every request of a
// server instance through one small pool.
export function getDatabase(): Database {
  database ??= createDatabase(new Pool(poolConfig(getDatabaseUrl())));

  return database;
}

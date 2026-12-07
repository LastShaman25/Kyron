// Applies every migration in database/migrations, in order, to the app's
// Postgres (POSTGRES_URL, Supabase since Dec 2026). Runs on every Vercel
// deploy (the vercel-build script) and with `npm run db:migrate`, so each
// migration must be safe to run again. Prints file names only, never the
// address.
import { readdir, readFile } from "node:fs/promises";

import pg from "pg";

const databaseUrl = process.env.POSTGRES_URL?.trim();

if (!databaseUrl || databaseUrl.startsWith("replace_with")) {
  throw new Error("POSTGRES_URL is not configured.");
}

// The same connection settings as the app (server/db/database.ts): TLS for
// any host but this PC, without checking the issuer of Supabase's own
// certificates; sslmode in the address is left out so this decides it.
const address = new URL(databaseUrl);

for (const name of ["sslmode", "sslcert", "sslkey", "sslrootcert", "uselibpqcompat", "channel_binding"]) {
  address.searchParams.delete(name);
}

const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(address.hostname);
const client = new pg.Client({
  connectionString: address.toString(),
  connectionTimeoutMillis: 15_000,
  ...(local ? {} : { ssl: { rejectUnauthorized: false } }),
});

const migrationsDirectory = new URL("../database/migrations/", import.meta.url);
const migrationFiles = (await readdir(migrationsDirectory)).filter((file) => file.endsWith(".sql")).sort();

await client.connect();

try {
  for (const migrationFile of migrationFiles) {
    const migration = await readFile(new URL(migrationFile, migrationsDirectory), "utf8");

    try {
      await client.query(migration);
    } catch (error) {
      throw new Error(`Migration ${migrationFile} failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    console.log(`Applied ${migrationFile}.`);
  }
} finally {
  await client.end();
}

console.log(`Database migration completed (${migrationFiles.length} files).`);

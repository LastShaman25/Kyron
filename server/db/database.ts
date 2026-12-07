// The app's way of talking to Postgres, on the standard `pg` driver. It keeps
// the three forms the repositories were written for (on Neon's driver until
// Dec 2026):
// - sql`… ${value} …`: a query whose values are sent as parameters, never
//   spliced into the text; it runs when awaited;
// - sql.query(text, values): a query written as text with $1, $2, …;
// - sql.transaction([...]) or sql.transaction((tx) => [...]): queries run in
//   order in one transaction on one connection, all or nothing, giving each
//   query's rows.
// Each form gives the rows. Postgres errors come through unchanged (their
// code and constraint), and values are read with pg's usual parsers (JSON
// parsed, timestamps as dates), as Neon's driver did.

import type { Pool, PoolClient, PoolConfig, QueryResultRow } from "pg";

type Rows = QueryResultRow[];

export type SqlText = { readonly text: string; readonly values: unknown[] };

// A query from the sql`…` tag. It runs when awaited, or inside a transaction.
export class DatabaseQuery implements PromiseLike<Rows> {
  #result: Promise<Rows> | null = null;

  constructor(
    readonly sql: SqlText,
    private readonly execute: (sql: SqlText) => Promise<Rows>,
  ) {}

  then<TResult1 = Rows, TResult2 = never>(
    onFulfilled?: ((rows: Rows) => TResult1 | PromiseLike<TResult1>) | null,
    onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    this.#result ??= this.execute(this.sql);

    return this.#result.then(onFulfilled, onRejected);
  }

  catch<TResult = never>(onRejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null): Promise<Rows | TResult> {
    return this.then(undefined, onRejected);
  }
}

type Tag = (strings: TemplateStringsArray, ...values: unknown[]) => DatabaseQuery;

export type Database = Tag & {
  query(text: string, values?: unknown[]): Promise<Rows>;
  transaction(queries: DatabaseQuery[] | ((sql: Tag) => DatabaseQuery[])): Promise<Rows[]>;
};

// "a = $1 AND b = $2" from the tag's pieces.
export function sqlText(strings: TemplateStringsArray, values: unknown[]): SqlText {
  return {
    text: strings.reduce((text, part, index) => `${text}$${index}${part}`),
    values,
  };
}

export function createDatabase(pool: Pick<Pool, "query" | "connect">): Database {
  const run = async ({ text, values }: SqlText): Promise<Rows> => (await pool.query(text, values)).rows;
  const tag: Tag = (strings, ...values) => new DatabaseQuery(sqlText(strings, values), run);

  return Object.assign(tag, {
    query: (text: string, values: unknown[] = []) => run({ text, values }),
    async transaction(queries: DatabaseQuery[] | ((sql: Tag) => DatabaseQuery[])): Promise<Rows[]> {
      const list = typeof queries === "function" ? queries(tag) : queries;
      const client: PoolClient = await pool.connect();
      // A connection that could not roll back is closed, not reused.
      let broken = false;

      try {
        await client.query("BEGIN");

        const results: Rows[] = [];

        for (const query of list) {
          results.push((await client.query(query.sql.text, query.sql.values)).rows);
        }

        await client.query("COMMIT");

        return results;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          broken = true;
        }

        throw error;
      } finally {
        client.release(broken);
      }
    },
  });
}

// A small pool per server instance: Vercel runs many instances, and the
// Supabase pooler shares the database's own connections between them.
// Connections leave TLS on for any host but this PC. Supabase signs its
// certificates with its own authority, which Node does not know, so the
// connection is encrypted without checking the certificate's issuer.
// sslmode and related settings in the address are left out, so this
// decides it.
export function poolConfig(url: string): PoolConfig {
  const address = new URL(url);

  for (const name of ["sslmode", "sslcert", "sslkey", "sslrootcert", "uselibpqcompat", "channel_binding"]) {
    address.searchParams.delete(name);
  }

  return {
    connectionString: address.toString(),
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
    ...(isThisComputer(address.hostname) ? {} : { ssl: { rejectUnauthorized: false } }),
  };
}

function isThisComputer(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

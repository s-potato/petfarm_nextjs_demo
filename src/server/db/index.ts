import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

type Db = ReturnType<typeof drizzle<typeof schema>>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// One pool per process (Next's dev server reloads modules; the pool stays on globalThis).
const g = globalThis as unknown as { __petfarmDb?: { sql: postgres.Sql; db: Db; url: string } };

function open(): { sql: postgres.Sql; db: Db } {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set (see .env.example).');
  if (g.__petfarmDb?.url !== url) {
    const sql = postgres(url, { max: 10, onnotice: () => {} });
    g.__petfarmDb = { sql, db: drizzle(sql, { schema }), url };
  }
  return g.__petfarmDb;
}

export const db = (): Db => open().db;
export const sqlClient = (): postgres.Sql => open().sql;
export { schema };

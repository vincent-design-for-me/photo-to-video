import { drizzle, type AnyD1Database, type DrizzleD1Database } from "drizzle-orm/d1";
import { getD1Database, type D1DatabaseLike, type D1HttpDatabase } from "../cloudflare/d1";
import { schema } from "./schema";

export type AppDb = DrizzleD1Database<typeof schema>;

/**
 * Wrap any D1Database-compatible client (production `D1HttpDatabase`, Workers binding,
 * or test mock) with a typed Drizzle ORM instance.
 */
export function createDrizzleD1(client: D1DatabaseLike): AppDb {
  return drizzle(client as unknown as AnyD1Database, { schema });
}

const drizzleCache = new WeakMap<D1HttpDatabase, AppDb>();

export function getDb(): AppDb {
  const d1 = getD1Database();
  let db = drizzleCache.get(d1);
  if (!db) {
    db = createDrizzleD1(d1);
    drizzleCache.set(d1, db);
  }
  return db;
}

export * from "./schema";

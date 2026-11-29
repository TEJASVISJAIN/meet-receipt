import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const globalForDb = globalThis as unknown as { sql?: postgres.Sql };
const url = process.env.DATABASE_URL!;
// Neon's pooled endpoint (host ending in "-pooler") runs PgBouncer in transaction mode: no prepared statements.
const pooled = /-pooler\./.test(url);
const connection = globalForDb.sql ?? postgres(url, { max: 5, prepare: !pooled, onnotice: () => {} });
if (process.env.NODE_ENV !== "production") globalForDb.sql = connection;

export const db = drizzle(connection, { schema });

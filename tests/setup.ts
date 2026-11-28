import { beforeEach } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { installFakeAdapters } from "@/adapters/fakes";

beforeEach(async () => {
  const tables = await db.execute<{ tablename: string }>(
    sql`select tablename from pg_tables where schemaname = 'public'`,
  );
  if (tables.length > 0) {
    const names = tables.map((row) => `"${row.tablename}"`).join(", ");
    await db.execute(sql.raw(`truncate ${names} restart identity cascade`));
  }
  installFakeAdapters();
});

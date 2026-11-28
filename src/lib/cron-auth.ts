import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";

/** Vercel cron sends `Authorization: Bearer $CRON_SECRET`. Returns a 401 response when it doesn't match. */
export function rejectUnlessCron(request: NextRequest): NextResponse | null {
  const secret = process.env.CRON_SECRET;
  const presented = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const ok = Boolean(secret) && presented.length === expected.length && timingSafeEqual(Buffer.from(presented), Buffer.from(expected));
  return ok ? null : NextResponse.json({ error: "unauthorized" }, { status: 401 });
}

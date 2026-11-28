import { NextResponse, type NextRequest } from "next/server";
import { rejectUnlessCron } from "@/lib/cron-auth";
import { sendDigest } from "@/lib/digest";

/** Runs every 15 minutes; sends only when the org's digest day and time (in its timezone) has come. */
export async function GET(request: NextRequest) {
  const rejected = rejectUnlessCron(request);
  if (rejected) return rejected;
  return NextResponse.json(await sendDigest(new Date()));
}

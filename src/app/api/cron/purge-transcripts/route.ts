import { NextResponse, type NextRequest } from "next/server";
import { rejectUnlessCron } from "@/lib/cron-auth";
import { purgeExpiredTranscripts } from "@/lib/transcripts";

export async function GET(request: NextRequest) {
  const rejected = rejectUnlessCron(request);
  if (rejected) return rejected;
  return NextResponse.json({ purged: await purgeExpiredTranscripts(new Date()) });
}

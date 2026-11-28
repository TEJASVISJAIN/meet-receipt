import { NextResponse, type NextRequest } from "next/server";
import { syncCalendars } from "@/lib/calendar-sync";
import { rejectUnlessCron } from "@/lib/cron-auth";

export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const rejected = rejectUnlessCron(request);
  if (rejected) return rejected;
  const result = await syncCalendars();
  if (result.errors.length) console.error("Calendar sync errors", result.errors);
  return NextResponse.json(result);
}

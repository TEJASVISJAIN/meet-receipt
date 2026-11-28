import { NextResponse, type NextRequest } from "next/server";
import { rejectUnlessCron } from "@/lib/cron-auth";
import { linkSlackUsers } from "@/lib/slack-users";

export async function GET(request: NextRequest) {
  const rejected = rejectUnlessCron(request);
  if (rejected) return rejected;
  return NextResponse.json(await linkSlackUsers());
}

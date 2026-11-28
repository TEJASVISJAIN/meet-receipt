import { NextResponse, type NextRequest } from "next/server";
import { listAlerts } from "@/lib/alerts";
import { requireFounder } from "@/lib/require-founder";

export async function GET(request: NextRequest) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  return NextResponse.json(await listAlerts());
}

import { NextResponse, type NextRequest } from "next/server";
import { requireFounder } from "@/lib/require-founder";
import { listSeries } from "@/lib/series";

export async function GET(request: NextRequest) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  return NextResponse.json(await listSeries());
}

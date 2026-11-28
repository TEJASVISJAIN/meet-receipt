import { NextResponse, type NextRequest } from "next/server";
import { requireFounder } from "@/lib/require-founder";
import { getSeries } from "@/lib/series";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const detail = await getSeries((await context.params).id);
  return detail ? NextResponse.json(detail) : NextResponse.json({ error: "not found" }, { status: 404 });
}

import { NextResponse, type NextRequest } from "next/server";
import { getMeeting } from "@/lib/meetings";
import { requireFounder } from "@/lib/require-founder";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const detail = await getMeeting(Number((await context.params).id));
  return detail ? NextResponse.json(detail) : NextResponse.json({ error: "not found" }, { status: 404 });
}

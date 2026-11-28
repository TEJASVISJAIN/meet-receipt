import { NextResponse, type NextRequest } from "next/server";
import { listMeetings } from "@/lib/meetings";
import { requireFounder } from "@/lib/require-founder";

export async function GET(request: NextRequest) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const params = request.nextUrl.searchParams;
  return NextResponse.json(
    await listMeetings({
      sort: params.get("sort") === "date" ? "date" : "cost",
      personEmail: params.get("person") ?? undefined,
      includeUnpriced: params.get("include") === "all",
    }),
  );
}

import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db/client";
import { series } from "@/db/schema";
import { eq } from "drizzle-orm";
import { backTo, formFields } from "@/lib/form-route";
import { recomputeSeries } from "@/lib/recompute";
import { requireFounder } from "@/lib/require-founder";

/** Form post from the series page; needs confirm=yes because it rewrites every instance's history. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const id = decodeURIComponent((await context.params).id);
  const page = `/series/${encodeURIComponent(id)}`;
  const { confirm } = await formFields(request);
  const [target] = await db.select({ id: series.id }).from(series).where(eq(series.id, id));
  if (!target) return backTo(request, "/series", { error: "recompute: series not found" });
  if (confirm !== "yes") return backTo(request, page, { error: "recompute: tick the box to confirm it rewrites this series' costs" });
  await recomputeSeries(id);
  return backTo(request, page);
}

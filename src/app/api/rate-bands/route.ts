import { NextResponse, type NextRequest } from "next/server";
import { backTo, firstIssue, formFields } from "@/lib/form-route";
import { requireFounder } from "@/lib/require-founder";
import { createRateBand, listRateBands, rateBandInput } from "@/lib/roster";

export async function GET(request: NextRequest) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  return NextResponse.json(await listRateBands());
}

export async function POST(request: NextRequest) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const parsed = rateBandInput.safeParse(await formFields(request));
  if (!parsed.success) return backTo(request, "/people", { error: firstIssue(parsed.error) });
  try {
    await createRateBand(parsed.data);
  } catch (error) {
    if (isUniqueViolation(error)) return backTo(request, "/people", { error: `name: A band called "${parsed.data.name}" already exists` });
    throw error;
  }
  return backTo(request, "/people");
}

export function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } })?.cause ?? error;
  return (cause as { code?: string })?.code === "23505";
}

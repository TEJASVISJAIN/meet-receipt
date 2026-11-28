import { NextResponse, type NextRequest } from "next/server";
import { backTo, firstIssue, formFields } from "@/lib/form-route";
import { requireFounder } from "@/lib/require-founder";
import { deleteRateBand, rateBandInput, updateRateBand } from "@/lib/roster";
import { isUniqueViolation } from "../route";

/** Form posts from the People page: intent=update (name, hourlyRate) or intent=delete. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const id = Number((await context.params).id);
  const { intent, ...fields } = await formFields(request);

  if (intent === "delete") {
    await deleteRateBand(id);
    return backTo(request, "/people");
  }
  const parsed = rateBandInput.safeParse(fields);
  if (!parsed.success) return backTo(request, "/people", { error: firstIssue(parsed.error) });
  try {
    await updateRateBand(id, parsed.data);
  } catch (error) {
    if (isUniqueViolation(error)) return backTo(request, "/people", { error: `name: A band called "${parsed.data.name}" already exists` });
    throw error;
  }
  return backTo(request, "/people");
}

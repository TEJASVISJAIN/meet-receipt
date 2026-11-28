import { NextResponse, type NextRequest } from "next/server";
import { isUniqueViolation } from "@/app/api/rate-bands/route";
import { backTo, firstIssue, formFields } from "@/lib/form-route";
import { requireFounder } from "@/lib/require-founder";
import { addPerson, listRoster, personInput } from "@/lib/roster";

export async function GET(request: NextRequest) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  return NextResponse.json(await listRoster());
}

export async function POST(request: NextRequest) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const parsed = personInput.safeParse(await formFields(request));
  if (!parsed.success) return backTo(request, "/people", { error: firstIssue(parsed.error) });
  try {
    await addPerson(parsed.data);
  } catch (error) {
    if (isUniqueViolation(error)) return backTo(request, "/people", { error: `email: ${parsed.data.email} is already on the roster` });
    throw error;
  }
  return backTo(request, "/people");
}

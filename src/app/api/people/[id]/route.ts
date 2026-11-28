import { NextResponse, type NextRequest } from "next/server";
import { backTo, firstIssue, formFields } from "@/lib/form-route";
import { requireFounder } from "@/lib/require-founder";
import { personUpdate, updatePerson } from "@/lib/roster";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const id = Number((await context.params).id);
  const parsed = personUpdate.safeParse(await formFields(request));
  if (!parsed.success) return backTo(request, "/people", { error: firstIssue(parsed.error) });
  if (!(await updatePerson(id, parsed.data))) return backTo(request, "/people", { error: "person: not found" });
  return backTo(request, "/people");
}

import { NextResponse, type NextRequest } from "next/server";
import { backTo, formFields } from "@/lib/form-route";
import { setMeetingOptOut, setSeriesOptOut } from "@/lib/opt-out";
import { requireFounder } from "@/lib/require-founder";

/** Form post from the meeting page: scope=meeting|series, value=on|off. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const id = Number((await context.params).id);
  const { scope, value } = await formFields(request);
  const page = `/meetings/${id}`;
  if ((scope !== "meeting" && scope !== "series") || (value !== "on" && value !== "off")) return backTo(request, page, { error: "opt-out: invalid request" });

  const result = scope === "meeting" ? await setMeetingOptOut(id, value === "on") : await setSeriesOptOut(id, value === "on");
  if (!result.ok) return backTo(request, page, { error: scope === "series" ? "opt-out: this meeting is not part of a series" : "opt-out: meeting not found" });
  if (result.botErrors.length) {
    return backTo(request, page, { error: `Saved, but Meet Receipt couldn't cancel a scheduled bot, so it may still join. Remove it from the call if it does. (${result.botErrors[0]})` });
  }
  return backTo(request, page);
}

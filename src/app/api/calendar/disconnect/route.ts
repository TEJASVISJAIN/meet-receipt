import { NextResponse, type NextRequest } from "next/server";
import { removeCalendarConnection } from "@/lib/calendar-access";
import { backTo, formFields } from "@/lib/form-route";
import { requireFounder } from "@/lib/require-founder";

/** Form post from Home: forgets a connected calendar. Meetings already imported stay. */
export async function POST(request: NextRequest) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const { id } = await formFields(request);
  const removed = Number.isInteger(Number(id)) && id ? await removeCalendarConnection(Number(id)) : false;
  return backTo(request, "/home", removed ? {} : { error: "calendar: connection not found" });
}

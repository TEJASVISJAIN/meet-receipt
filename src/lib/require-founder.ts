import { NextResponse, type NextRequest } from "next/server";
import { founderFromToken, SESSION_COOKIE } from "./session";

/** Route-handler guard: the founder's email, or a 401 response to return as-is. */
export async function requireFounder(request: NextRequest): Promise<string | NextResponse> {
  const email = await founderFromToken(request.cookies.get(SESSION_COOKIE)?.value);
  return email ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
}

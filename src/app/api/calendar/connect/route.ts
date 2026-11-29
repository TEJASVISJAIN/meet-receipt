import { NextResponse, type NextRequest } from "next/server";
import { generateCodeVerifier, generateState } from "arctic";
import { adapters } from "@/adapters";
import { calendarAccessMode } from "@/lib/calendar-access";
import { backTo } from "@/lib/form-route";
import { requireFounder } from "@/lib/require-founder";

const OAUTH_COOKIE = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", maxAge: 600 };

/**
 * Form post from Home: sends a founder to Google to approve read-only calendar access. Google returns to the
 * same callback as sign-in (no extra redirect URI to register); a purpose cookie tells the two apart.
 */
export async function POST(request: NextRequest) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  if (calendarAccessMode() !== "connected") return backTo(request, "/home", { error: "calendar: connecting calendars is off (CALENDAR_ACCESS isn't \"connected\")" });

  const state = generateState();
  const codeVerifier = generateCodeVerifier();
  let url: URL;
  try {
    url = adapters().googleSignIn.calendarAuthorizationUrl(state, codeVerifier);
  } catch {
    return backTo(request, "/home", { error: "calendar: Google sign-in isn't configured (SETUP.md step 2)" });
  }
  const response = NextResponse.redirect(url, 303);
  response.cookies.set("mr_oauth_state", state, OAUTH_COOKIE);
  response.cookies.set("mr_oauth_verifier", codeVerifier, OAUTH_COOKIE);
  response.cookies.set("mr_oauth_purpose", "calendar", OAUTH_COOKIE);
  return response;
}

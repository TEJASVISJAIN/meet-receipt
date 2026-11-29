import { NextResponse, type NextRequest } from "next/server";
import { adapters } from "@/adapters";
import { calendarAccessMode, saveCalendarConnection } from "@/lib/calendar-access";
import { createSessionToken, founderFromToken, SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";
import { isFounder } from "@/lib/settings";

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const expectedState = request.cookies.get("mr_oauth_state")?.value;
  const codeVerifier = request.cookies.get("mr_oauth_verifier")?.value;

  if (!code || !state || !expectedState || !codeVerifier || state !== expectedState) {
    return refuse(request, "invalid_request");
  }
  if (request.cookies.get("mr_oauth_purpose")?.value === "calendar") return connectCalendar(request, code, codeVerifier);

  const { email, emailVerified } = await adapters().googleSignIn.exchange(code, codeVerifier);
  if (!emailVerified || !(await isFounder(email))) {
    return refuse(request, "not_allowed");
  }

  const response = NextResponse.redirect(new URL("/home", request.url));
  response.cookies.set(SESSION_COOKIE, await createSessionToken(email.toLowerCase()), sessionCookieOptions);
  clearOauthCookies(response);
  return response;
}

/** The return leg of "Connect your Google Calendar": only a signed-in founder can attach a calendar. */
async function connectCalendar(request: NextRequest, code: string, codeVerifier: string) {
  const back = (error?: string) => {
    const url = new URL("/home", request.url);
    if (error) url.searchParams.set("error", error);
    else url.searchParams.set("saved", "1");
    const response = NextResponse.redirect(url);
    clearOauthCookies(response);
    return response;
  };
  const founder = await founderFromToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!founder) return refuse(request, "not_allowed");
  if (calendarAccessMode() !== "connected") return back("calendar: connecting calendars is off");

  const consent = await adapters().googleSignIn.exchangeForCalendar(code, codeVerifier);
  if (!consent.emailVerified || !consent.email) return back("calendar: Google didn't confirm that account's email");
  if (!consent.calendarGranted) return back("calendar: tick \"See your calendars\" on Google's screen so Meet Receipt can read the calendar");
  if (!consent.refreshToken) return back("calendar: Google didn't grant ongoing access. Remove Meet Receipt at myaccount.google.com/permissions, then connect again");
  await saveCalendarConnection(consent.email, founder, consent.refreshToken, new Date());
  return back();
}

function refuse(request: NextRequest, reason: string) {
  const response = NextResponse.redirect(new URL(`/login?error=${reason}`, request.url));
  clearOauthCookies(response);
  return response;
}

function clearOauthCookies(response: NextResponse) {
  response.cookies.delete("mr_oauth_state");
  response.cookies.delete("mr_oauth_verifier");
  response.cookies.delete("mr_oauth_purpose");
}

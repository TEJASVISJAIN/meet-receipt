import { NextResponse, type NextRequest } from "next/server";
import { adapters } from "@/adapters";
import { createSessionToken, SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";
import { isFounder } from "@/lib/settings";

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const expectedState = request.cookies.get("mr_oauth_state")?.value;
  const codeVerifier = request.cookies.get("mr_oauth_verifier")?.value;

  if (!code || !state || !expectedState || !codeVerifier || state !== expectedState) {
    return refuse(request, "invalid_request");
  }

  const { email, emailVerified } = await adapters().googleSignIn.exchange(code, codeVerifier);
  if (!emailVerified || !(await isFounder(email))) {
    return refuse(request, "not_allowed");
  }

  const response = NextResponse.redirect(new URL("/settings", request.url));
  response.cookies.set(SESSION_COOKIE, await createSessionToken(email.toLowerCase()), sessionCookieOptions);
  clearOauthCookies(response);
  return response;
}

function refuse(request: NextRequest, reason: string) {
  const response = NextResponse.redirect(new URL(`/login?error=${reason}`, request.url));
  clearOauthCookies(response);
  return response;
}

function clearOauthCookies(response: NextResponse) {
  response.cookies.delete("mr_oauth_state");
  response.cookies.delete("mr_oauth_verifier");
}

import { NextResponse, type NextRequest } from "next/server";
import { generateCodeVerifier, generateState } from "arctic";
import { adapters } from "@/adapters";

const OAUTH_COOKIE = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", maxAge: 600 };

export async function GET(request: NextRequest) {
  const state = generateState();
  const codeVerifier = generateCodeVerifier();
  let authorizationUrl: URL;
  try {
    authorizationUrl = adapters().googleSignIn.authorizationUrl(state, codeVerifier);
  } catch (error) {
    console.error("Google sign-in is not configured", error);
    return NextResponse.redirect(new URL("/login?error=not_configured", request.url));
  }
  const response = NextResponse.redirect(authorizationUrl);
  response.cookies.set("mr_oauth_state", state, OAUTH_COOKIE);
  response.cookies.set("mr_oauth_verifier", codeVerifier, OAUTH_COOKIE);
  // A plain sign-in must never be taken for an abandoned "connect calendar" attempt.
  response.cookies.delete("mr_oauth_purpose");
  return response;
}

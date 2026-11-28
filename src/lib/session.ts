import { SignJWT, jwtVerify } from "jose";
import { isFounder } from "./settings";

export const SESSION_COOKIE = "mr_session";
const SESSION_DAYS = 7;

function key() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters. See SETUP.md.");
  return new TextEncoder().encode(secret);
}

export async function createSessionToken(email: string): Promise<string> {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_DAYS}d`)
    .sign(key());
}

export const sessionCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: SESSION_DAYS * 24 * 60 * 60,
};

/**
 * Returns the founder's email for a valid session, or null. The allowlist is re-checked on
 * every request so removing a founder from settings revokes access immediately.
 */
export async function founderFromToken(token: string | undefined): Promise<string | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify<{ email: string }>(token, key());
    return (await isFounder(payload.email)) ? payload.email : null;
  } catch {
    return null;
  }
}

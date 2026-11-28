import { Google, decodeIdToken } from "arctic";
import type { Adapters, CalendarAdapter, GoogleSignInAdapter, LlmAdapter, RecallAdapter, SlackAdapter } from "./types";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}. See SETUP.md.`);
  return value;
}

function notYetBuilt(slice: string): never {
  throw new Error(`Not implemented yet: arrives in slice ${slice}.`);
}

const googleSignIn: GoogleSignInAdapter = {
  authorizationUrl(state, codeVerifier) {
    return client().createAuthorizationURL(state, codeVerifier, ["openid", "email"]);
  },
  async exchange(code, codeVerifier) {
    const tokens = await client().validateAuthorizationCode(code, codeVerifier);
    const claims = decodeIdToken(tokens.idToken()) as { email?: string; email_verified?: boolean };
    return { email: claims.email ?? "", emailVerified: claims.email_verified === true };
  },
};

function client() {
  return new Google(
    requireEnv("GOOGLE_OAUTH_CLIENT_ID"),
    requireEnv("GOOGLE_OAUTH_CLIENT_SECRET"),
    `${requireEnv("APP_URL")}/api/auth/callback`,
  );
}

const calendar: CalendarAdapter = { listEvents: () => notYetBuilt("03") };
const recall: RecallAdapter = { createBot: () => notYetBuilt("06") };
const slack: SlackAdapter = { sendDm: () => notYetBuilt("05") };
const llm: LlmAdapter = { extract: () => notYetBuilt("09") };

export const realAdapters: Adapters = { googleSignIn, calendar, recall, slack, llm };

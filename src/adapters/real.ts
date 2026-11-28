import { Google, decodeIdToken } from "arctic";
import { importPKCS8, SignJWT } from "jose";
import type { Adapters, CalendarAdapter, GoogleCalendarEvent, GoogleSignInAdapter, LlmAdapter, RecallAdapter, SlackAdapter, SlackUser } from "./types";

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

// ---- Google Calendar via a service account with domain-wide delegation ----

const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
const EVENT_FIELDS =
  "nextPageToken,items(id,iCalUID,status,summary,description,location,visibility,start,end,recurringEventId,originalStartTime,organizer,attendees,hangoutLink,conferenceData)";

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

let serviceAccount: ServiceAccountKey | null = null;
const accessTokens = new Map<string, { token: string; expiresAt: number }>();

function serviceAccountKey(): ServiceAccountKey {
  if (!serviceAccount) {
    const raw = requireEnv("GOOGLE_SERVICE_ACCOUNT_KEY").trim();
    serviceAccount = JSON.parse(raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8")) as ServiceAccountKey;
  }
  return serviceAccount;
}

/** Signs a JWT assertion impersonating `subject` and exchanges it for a calendar.readonly access token. */
async function accessTokenFor(subject: string): Promise<string> {
  const cached = accessTokens.get(subject);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const key = serviceAccountKey();
  const tokenUri = key.token_uri ?? "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({ scope: CALENDAR_SCOPE })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(key.client_email)
    .setSubject(subject)
    .setAudience(tokenUri)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(await importPKCS8(key.private_key, "RS256"));

  const response = await fetch(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const body = (await response.json()) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!response.ok || !body.access_token) {
    throw new Error(`Google token exchange for ${subject} failed: ${body.error ?? response.status} ${body.error_description ?? ""}`.trim());
  }
  accessTokens.set(subject, { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 });
  return body.access_token;
}

const calendar: CalendarAdapter = {
  async getEvent(userEmail, eventId) {
    const token = await accessTokenFor(userEmail);
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`);
    url.searchParams.set("fields", "id,iCalUID,status,summary,start,end,recurrence,organizer");
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    const body = (await response.json()) as GoogleCalendarEvent & { error?: { message?: string } };
    if (!response.ok) throw new Error(`Calendar get ${eventId} for ${userEmail} failed: ${body.error?.message ?? response.status}`);
    return body;
  },

  async listEvents(userEmail, { timeMin, timeMax }) {
    const token = await accessTokenFor(userEmail);
    const events: GoogleCalendarEvent[] = [];
    let pageToken: string | undefined;
    do {
      const url = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events");
      url.search = new URLSearchParams({
        singleEvents: "true",
        showDeleted: "true",
        orderBy: "startTime",
        maxResults: "2500",
        timeMin,
        timeMax,
        fields: EVENT_FIELDS,
        ...(pageToken ? { pageToken } : {}),
      }).toString();
      const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
      const body = (await response.json()) as { items?: GoogleCalendarEvent[]; nextPageToken?: string; error?: { message?: string } };
      if (!response.ok) throw new Error(`Calendar list for ${userEmail} failed: ${body.error?.message ?? response.status}`);
      events.push(...(body.items ?? []));
      pageToken = body.nextPageToken;
    } while (pageToken);
    return events;
  },
};
const recall: RecallAdapter = { createBot: () => notYetBuilt("06") };
// ---- Slack Web API with the bot token ----

const SLACK_MAX_RETRIES = 3;

/** Calls a Slack Web API method, waiting out 429 rate limits, and throws on `ok: false`. */
async function slackApi<T>(method: string, body: Record<string, unknown>, attempt = 0): Promise<T> {
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { authorization: `Bearer ${requireEnv("SLACK_BOT_TOKEN")}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  });
  if (response.status === 429 && attempt < SLACK_MAX_RETRIES) {
    const waitSeconds = Number(response.headers.get("retry-after") ?? "1");
    await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
    return slackApi(method, body, attempt + 1);
  }
  const payload = (await response.json()) as { ok: boolean; error?: string } & T;
  if (!payload.ok) throw new Error(`Slack ${method} failed: ${payload.error ?? response.status}`);
  return payload;
}

const slack: SlackAdapter = {
  async listUsers() {
    const users: SlackUser[] = [];
    let cursor: string | undefined;
    do {
      const page = await slackApi<{
        members: { id: string; deleted?: boolean; is_bot?: boolean; profile?: { email?: string } }[];
        response_metadata?: { next_cursor?: string };
      }>("users.list", { limit: 200, ...(cursor ? { cursor } : {}) });
      for (const member of page.members) {
        users.push({ id: member.id, email: member.profile?.email ?? null, deleted: member.deleted === true, isBot: member.is_bot === true || member.id === "USLACKBOT" });
      }
      cursor = page.response_metadata?.next_cursor || undefined;
    } while (cursor);
    return users;
  },

  async sendDm(slackUserId, message) {
    const { channel } = await slackApi<{ channel: { id: string } }>("conversations.open", { users: slackUserId });
    await slackApi("chat.postMessage", { channel: channel.id, text: message.text, ...(message.blocks ? { blocks: message.blocks } : {}) });
  },
};
const llm: LlmAdapter = { extract: () => notYetBuilt("09") };

export const realAdapters: Adapters = { googleSignIn, calendar, recall, slack, llm };

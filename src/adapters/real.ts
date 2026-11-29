import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { Google, OAuth2RequestError, decodeIdToken } from "arctic";
import { createHash } from "node:crypto";
import { importPKCS8, SignJWT } from "jose";
import { CalendarAccessRevoked, type CalendarAuth } from "./types";
import type { Adapters, CalendarAdapter, GoogleCalendarEvent, GoogleSignInAdapter, LlmAdapter, RecallAdapter, RecallParticipantEvent, RecallSpeakerSegment, RecallTranscriptBlock, SlackAdapter, SlackUser } from "./types";
import { capturePayload } from "@/lib/capture";
import { EXTRACTION_SYSTEM_PROMPT, ExtractionOutput, MODELS_WITH_SERVER_FALLBACK, extractionEffort, extractionModel, extractionUserMessage } from "@/lib/extraction-schema";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}. See SETUP.md.`);
  return value;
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
  calendarAuthorizationUrl(state, codeVerifier) {
    const url = client().createAuthorizationURL(state, codeVerifier, ["openid", "email", CALENDAR_SCOPE]);
    // Offline access returns a refresh token; prompt=consent makes Google send one even on a reconnect.
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    return url;
  },
  async exchangeForCalendar(code, codeVerifier) {
    const tokens = await client().validateAuthorizationCode(code, codeVerifier);
    const claims = decodeIdToken(tokens.idToken()) as { email?: string; email_verified?: boolean };
    // Google lets people untick individual permissions, so check the calendar scope was actually granted.
    const granted = tokens.hasScopes() ? tokens.scopes() : [];
    return {
      email: claims.email ?? "",
      emailVerified: claims.email_verified === true,
      refreshToken: tokens.hasRefreshToken() ? tokens.refreshToken() : null,
      calendarGranted: granted.includes(CALENDAR_SCOPE),
    };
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
/** An access token for a connected calendar, from the founder's own refresh token. */
async function accessTokenFromRefresh(refreshToken: string): Promise<string> {
  const cacheKey = `refresh:${createHash("sha256").update(refreshToken).digest("hex")}`;
  const cached = accessTokens.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  try {
    const tokens = await client().refreshAccessToken(refreshToken);
    accessTokens.set(cacheKey, { token: tokens.accessToken(), expiresAt: tokens.accessTokenExpiresAt().getTime() });
    return tokens.accessToken();
  } catch (error) {
    if (error instanceof OAuth2RequestError && error.code === "invalid_grant") {
      throw new CalendarAccessRevoked("Google no longer accepts this calendar connection; reconnect it on Home.");
    }
    throw error;
  }
}

async function calendarToken(subject: string, auth: CalendarAuth): Promise<string> {
  return auth ? accessTokenFromRefresh(auth.refreshToken) : accessTokenFor(subject);
}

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
  async getEvent(userEmail, eventId, auth) {
    const token = await calendarToken(userEmail, auth);
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`);
    url.searchParams.set("fields", "id,iCalUID,status,summary,start,end,recurrence,organizer");
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    const body = (await response.json()) as GoogleCalendarEvent & { error?: { message?: string } };
    if (!response.ok) throw new Error(`Calendar get ${eventId} for ${userEmail} failed: ${body.error?.message ?? response.status}`);
    return body;
  },

  async listEvents(userEmail, { timeMin, timeMax }, auth) {
    const token = await calendarToken(userEmail, auth);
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
// ---- Recall.ai bots ----

function recallUrl(path: string): string {
  return `https://${process.env.RECALL_REGION || "us-west-2"}.recall.ai/api/v1/${path}`;
}

async function recallFetch(path: string, init: RequestInit): Promise<Response> {
  return fetch(recallUrl(path), {
    ...init,
    headers: { authorization: `Token ${requireEnv("RECALL_API_KEY")}`, "content-type": "application/json", accept: "application/json", ...init.headers },
  });
}

const recall: RecallAdapter = {
  async createBot(input) {
    // Field names follow docs.recall.ai/reference/bot_create (read 2026-11-29). Two parts are not confirmed
    // verbatim in the docs and are checked in slice 15's real recording: the transcript provider shape, and
    // that video_mixed_mp4: null turns video recording off.
    const body = {
      meeting_url: input.meetingUrl,
      bot_name: input.botName,
      join_at: input.joinAt,
      metadata: input.metadata,
      chat: { on_bot_join: { send_to: "everyone", message: input.consentMessage, pin: true } },
      recording_config: {
        // Accuracy mode (Recall's default) lags the call by 3-10 minutes, which only matters after the meeting.
        transcript: input.recording.transcript ? { provider: { recallai_streaming: { mode: "prioritize_accuracy" } } } : null,
        participant_events: input.recording.participantEvents ? {} : null,
        video_mixed_mp4: input.recording.video ? {} : null,
        retention: { type: "timed", hours: input.retentionHours },
      },
    };
    const response = await recallFetch("bot/", { method: "POST", body: JSON.stringify(body) });
    const payload = (await response.json().catch(() => ({}))) as { id?: string; detail?: string };
    if (!response.ok || !payload.id) throw new Error(`Recall create bot failed: ${response.status} ${payload.detail ?? JSON.stringify(payload)}`.trim());
    return { id: payload.id };
  },

  async deleteBot(botId) {
    const response = await recallFetch(`bot/${encodeURIComponent(botId)}/`, { method: "DELETE" });
    // 405: the bot already joined or is about to, and can no longer be deleted.
    if (!response.ok && response.status !== 404) throw new Error(`Recall delete bot ${botId} failed: ${response.status}`);
  },

  async getParticipantEvents(botId) {
    const shortcuts = await mediaShortcuts(botId);
    // Docs place the URL under media_shortcuts; the first real recording confirms it (SETUP.md, shakedown).
    const url = readyUrl(shortcuts?.participant_events, shortcuts?.participant_events?.data?.participant_events_download_url);
    if (!url) throw new Error(`Recall participant events for ${botId} not ready`);
    const events = await downloadPresigned<RecallParticipantEvent[]>(url, `participant events for ${botId}`);
    await capturePayload("participant_events", botId, events);
    return events;
  },

  async getTranscript(botId) {
    const shortcuts = await mediaShortcuts(botId);
    const transcriptUrl = readyUrl(shortcuts?.transcript, shortcuts?.transcript?.data?.download_url);
    const timelineUrl = readyUrl(shortcuts?.participant_events, shortcuts?.participant_events?.data?.speaker_timeline_download_url);
    if (!transcriptUrl || !timelineUrl) throw new Error(`Recall transcript for ${botId} not ready`);
    const [transcript, speakerTimeline] = await Promise.all([
      downloadPresigned<RecallTranscriptBlock[]>(transcriptUrl, `transcript for ${botId}`),
      downloadPresigned<RecallSpeakerSegment[]>(timelineUrl, `speaker timeline for ${botId}`),
    ]);
    await capturePayload("transcript", botId, transcript);
    await capturePayload("speaker_timeline", botId, speakerTimeline);
    return { transcript, speakerTimeline };
  },

  async getStatusChanges(botId) {
    const response = await recallFetch(`bot/${encodeURIComponent(botId)}/`, { method: "GET" });
    if (!response.ok) throw new Error(`Recall retrieve bot ${botId} failed: ${response.status}`);
    const retrieved = (await response.json()) as { status_changes?: { code?: string; sub_code?: string | null; created_at?: string }[] };
    return (retrieved.status_changes ?? [])
      .filter((change) => change.code && change.created_at)
      .map((change) => ({ code: change.code!, subCode: change.sub_code ?? null, at: change.created_at! }));
  },

  async deleteMedia(botId) {
    const response = await recallFetch(`bot/${encodeURIComponent(botId)}/delete_media/`, { method: "POST" });
    // 409: a deletion is already in progress, which is what we want.
    if (!response.ok && response.status !== 409) throw new Error(`Recall delete media for ${botId} failed: ${response.status}`);
  },
};

interface RecallMediaStatus {
  status?: { code?: string };
}
interface RecallMediaShortcuts {
  transcript?: RecallMediaStatus & { data?: { download_url?: string } };
  participant_events?: RecallMediaStatus & { data?: { participant_events_download_url?: string; speaker_timeline_download_url?: string } };
}

/**
 * Recall says to read a media object's data only once its status is "done"; the bot can report done
 * before its media is (transcripts in accuracy mode lag the call by minutes). Not ready throws, and
 * the calendar cron retries.
 */
function readyUrl(media: RecallMediaStatus | undefined, url: string | undefined): string | undefined {
  if (media?.status?.code && media.status.code !== "done") return undefined;
  return url;
}

/** Download links for the bot's latest recording, from Retrieve Bot. */
async function mediaShortcuts(botId: string): Promise<RecallMediaShortcuts | undefined> {
  const response = await recallFetch(`bot/${encodeURIComponent(botId)}/`, { method: "GET" });
  if (!response.ok) throw new Error(`Recall retrieve bot ${botId} failed: ${response.status}`);
  const raw = await response.json();
  await capturePayload("retrieve_bot", botId, raw);
  const retrieved = raw as { recordings?: { media_shortcuts?: RecallMediaShortcuts }[] };
  return retrieved.recordings?.at(-1)?.media_shortcuts;
}

/** Recall download URLs are pre-signed and expire: fetched without an Authorization header. */
async function downloadPresigned<T>(url: string, what: string): Promise<T> {
  const file = await fetch(url);
  if (!file.ok) throw new Error(`Recall ${what} download failed: ${file.status}`);
  return (await file.json()) as T;
}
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
    // Slack is optional. Without a bot token there are no members to link, so nobody is sent a DM.
    if (!process.env.SLACK_BOT_TOKEN) return [];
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
    const posted = await slackApi<{ channel: string; ts: string }>("chat.postMessage", { channel: channel.id, text: message.text, ...(message.blocks ? { blocks: message.blocks } : {}) });
    return { channel: posted.channel, ts: posted.ts };
  },

  async postInThread(channel, threadTs, message) {
    await slackApi("chat.postMessage", { channel, thread_ts: threadTs, text: message.text, ...(message.blocks ? { blocks: message.blocks } : {}) });
  },

  async postToChannel(channel, message) {
    await slackApi("chat.postMessage", { channel, text: message.text, ...(message.blocks ? { blocks: message.blocks } : {}) });
  },

  async respond(responseUrl, message) {
    // response_url is pre-authorized by Slack: no token.
    const response = await fetch(responseUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(message) });
    if (!response.ok) throw new Error(`Slack response_url failed: ${response.status}`);
  },
};
let anthropicClient: Anthropic | undefined;

const llm: LlmAdapter = {
  async extract(input) {
    anthropicClient ??= new Anthropic({ apiKey: requireEnv("ANTHROPIC_API_KEY"), timeout: 120_000 });
    const model = extractionModel();
    const response = await anthropicClient.beta.messages.parse({
      model,
      max_tokens: 16000,
      output_config: { effort: extractionEffort(), format: betaZodOutputFormat(ExtractionOutput) },
      // Where the model supports it, a policy decline is re-run on a fallback model inside the same call.
      ...(MODELS_WITH_SERVER_FALLBACK.has(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      system: EXTRACTION_SYSTEM_PROMPT,
      messages: [{ role: "user", content: extractionUserMessage(input) }],
    });
    if (response.stop_reason === "refusal") {
      throw new Error(`The model declined to extract${response.stop_details?.category ? ` (${response.stop_details.category})` : ""}.`);
    }
    if (response.stop_reason === "max_tokens") throw new Error("The extraction was cut off at the output limit.");
    return { output: response.parsed_output, model: response.model };
  },
};

export const realAdapters: Adapters = { googleSignIn, calendar, recall, slack, llm };

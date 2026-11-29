# Setup checklist

Every console step Meet Receipt needs, in the order you'll want them. The steps are independent, so you can do them in parallel while the code is built. Each one says which environment variables it produces and how to check them.

Put every variable in `.env.local` for local development, and in **Vercel → Project → Settings → Environment Variables** for Preview and Production. `.env.example` lists them all.

| # | Step | Variables | Needed from slice |
|---|---|---|---|
| 1 | App basics | `APP_URL`, `SESSION_SECRET`, `FOUNDER_EMAILS`, `CRON_SECRET` | 01 |
| 2 | Google OAuth client (founder sign-in) | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | 01 |
| 3 | Vercel project and Postgres | `DATABASE_URL` | 01 |
| 4 | Calendar access: **either** a service account with domain-wide delegation (needs a Workspace admin) | `GOOGLE_SERVICE_ACCOUNT_KEY`, `GOOGLE_WORKSPACE_DOMAIN` | 03 |
| 4b | **or** connected calendars (no admin; works with Gmail; for testing) | `CALENDAR_ACCESS=connected`, `TOKEN_ENCRYPTION_KEY` | 03 |
| 5 | Slack app | `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET` | 05 |
| 6 | Recall.ai | `RECALL_API_KEY`, `RECALL_REGION`, `RECALL_WEBHOOK_SECRET` | 06 |
| 7 | Anthropic | `ANTHROPIC_API_KEY` | 09 |

---

## 1. App basics

- `APP_URL`: where the app is served, with no trailing slash. Locally `http://localhost:3000`; on Vercel, the production domain.
- `SESSION_SECRET`: signs founder session cookies. Generate one with `openssl rand -hex 32`. Use a different value per environment. Rotating it signs everyone out.
- `FOUNDER_EMAILS`: comma-separated Google emails. It seeds the founder allowlist **only the first time** settings are created. After that, the allowlist is edited on the Settings page.
- `CRON_SECRET`: Vercel sends it as a bearer token on cron calls. Generate it with `openssl rand -hex 32`.

**Verify:** `pnpm dev`, open `http://localhost:3000/api/health` and you should see `{"ok":true,"database":"ok"}` (needs step 3 or a local Postgres).

## 2. Google OAuth client (founder sign-in)

1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create a project named `meet-receipt` (or reuse one).
2. **APIs & Services → OAuth consent screen**: user type **Internal**, so only your Workspace can sign in and Google verification isn't needed. App name "Meet Receipt". Scopes: `openid`, `email`.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**, type **Web application**.
4. Authorized redirect URIs: `http://localhost:3000/api/auth/callback`, plus `https://<your-vercel-domain>/api/auth/callback` once step 3 exists. Preview deployments get new URLs each time, so add a stable preview alias if you want to sign in on previews.
5. Copy the client ID into `GOOGLE_OAUTH_CLIENT_ID` and the secret into `GOOGLE_OAUTH_CLIENT_SECRET`.

**Verify:** open `/login` and click **Sign in with Google**. An allowlisted account lands on Settings. Any other account comes back with "not on the founder allowlist".

## 3. Vercel project and Postgres

1. `vercel link` in the repo root, or import the GitHub repo at vercel.com/new. Framework: Next.js. No build settings to change.
2. **Storage → Create database → Neon (Postgres)** from the Marketplace, connected to the project. That sets `DATABASE_URL` for every environment.
3. Run migrations against it: `vercel env pull .env.production.local`, then `DATABASE_URL=<that url> pnpm db:migrate`.
4. Add the variables from steps 1 and 2 to Preview and Production.

5. **Scheduled jobs.** The calendar sync must run every 15 minutes (bots are booked at least 10 minutes ahead).
   - **Hobby plan (current setup):** Vercel only allows daily crons, so `vercel.json` has none and `.github/workflows/cron.yml` calls the routes instead: calendar and digest every 15 minutes, Slack linking and poll closing hourly, transcript purge daily. It needs the repository secret `CRON_SECRET` (same value as in Vercel) and the repository variable `APP_URL`. GitHub can start scheduled runs 5–30 minutes late, and pauses them in public repos after 60 days without commits. Run one by hand from **Actions → Scheduled jobs → Run workflow**.
   - **Pro plan:** delete the workflow and put this in `vercel.json`; Vercel then sends `CRON_SECRET` itself:
     ```json
     "crons": [
       { "path": "/api/cron/calendar", "schedule": "*/15 * * * *" },
       { "path": "/api/cron/digest", "schedule": "*/15 * * * *" },
       { "path": "/api/cron/slack-users", "schedule": "7 * * * *" },
       { "path": "/api/cron/close-polls", "schedule": "7 * * * *" },
       { "path": "/api/cron/purge-transcripts", "schedule": "37 3 * * *" }
     ]
     ```
6. Secrets added to production are stored as **sensitive**: `vercel env pull` writes placeholders for them, so keep your own copy of each key (a password manager) rather than expecting to pull it back.

**Verify:** `https://<deployment>/api/health` returns `{"ok":true,"database":"ok"}`. `/api/dev/simulate` returns 404 in production. A manual run of the Scheduled jobs workflow shows `200` for each route.

## 4. Google service account with domain-wide delegation (calendar reading)

Domain-wide delegation lets the app read every internal calendar without each person connecting their account. It is **read-only** and limited to calendars.

1. In the same Cloud project: **APIs & Services → Library → Google Calendar API → Enable**.
2. **IAM & Admin → Service accounts → Create**, named `meet-receipt-calendar`. It needs no project roles.
3. Open it, go to **Keys → Add key → JSON**, and download the file. Base64-encode it on one line (`base64 -i key.json | tr -d '\n'`) and store the result in `GOOGLE_SERVICE_ACCOUNT_KEY`. Then delete the downloaded file.
4. Copy the service account's **Unique ID** (a number, also called the OAuth client ID).
5. As a **Workspace super admin**, go to [admin.google.com](https://admin.google.com) → **Security → Access and data control → API controls → Manage domain-wide delegation → Add new**. Client ID: the number from step 4. Scope: exactly `https://www.googleapis.com/auth/calendar.readonly`.
6. `GOOGLE_WORKSPACE_DOMAIN`: your primary domain, e.g. `acme.com`. Everyone on it counts as internal.

**Verify:** delegation can take a few minutes to start working. Then run `pnpm verify:calendar you@acme.com` with the variables in `.env.local`. It lists your next five events through the service account.

After that, the calendar cron (`/api/cron/calendar`) imports the last 90 days for each person the first time it sees them, then re-checks the last 2 days and next 14 days on every run. New colleagues on your domain join the roster automatically, with no band, the first time they show up as an attendee. Their calendars are polled from the next run on. The founders on the allowlist are the starting point.

> This credential can read every calendar in the company. Store it only in Vercel encrypted env and `.env.local` (gitignored), never in the repo or chat.

## 4b. Connected calendars (no Workspace admin, Gmail works)

Use this instead of step 4 when you don't have a Workspace super admin, or want to test with personal Gmail accounts. Founders connect their own Google Calendar from Home with read-only consent, and Meet Receipt reads only connected calendars. One calendar is usually enough: every meeting you host or are invited to shows its full guest list there.

1. In Vercel, set `CALENDAR_ACCESS=connected` and `TOKEN_ENCRYPTION_KEY` (`openssl rand -hex 32`; it encrypts the stored refresh tokens). Leave `GOOGLE_WORKSPACE_DOMAIN` unset.
2. In Google Cloud, enable the **Google Calendar API** in the project that holds the OAuth client from step 2.
3. **APIs & Services → OAuth consent screen**: user type **External**, publishing status **Testing**. Under **Data access**, add the scope `https://www.googleapis.com/auth/calendar.readonly`. Under **Audience → Test users**, add every Google account that will sign in or connect a calendar.
4. No new redirect URI: connecting returns through `/api/auth/callback`, the one from step 2.
5. Sign in, then **Home → Connect your Google Calendar**. Google warns the app is unverified; that's expected in Testing (choose Continue). Leave "See your calendars" ticked.
6. On **People & rates**, add each test colleague and tick **internal**. With no company domain, internal means "on the roster and marked internal"; anyone else in a meeting is an outside guest, and a meeting with an outside guest gets no bot.

**Limits while the app is in Testing:** Google expires these approvals after **7 days**. Home then shows the calendar as "needs reconnecting" and the sync skips it until you reconnect (two clicks). Publishing the app for real needs Google's verification of the calendar scope; for your own company, use step 4 instead.

**Verify:** after connecting, Home shows the calendar with "first read on the next sync"; run **Actions → Scheduled jobs → Run workflow** (calendar) and it shows "read" with a time, and your meetings appear under Meetings.

## 5. Slack app

1. Go to [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App → From scratch**, name it "Meet Receipt", and pick your workspace.
2. **OAuth & Permissions → Bot Token Scopes**: `chat:write`, `im:write`, `users:read`, `users:read.email`. Nothing else.
3. **Interactivity & Shortcuts**: on. Request URL `https://<your-domain>/api/slack/interactivity`. This handles poll buttons and the digest threshold control.
4. **Install to Workspace**, then copy the **Bot User OAuth Token** (`xoxb-…`) into `SLACK_BOT_TOKEN`.
5. **Basic Information → Signing Secret** goes into `SLACK_SIGNING_SECRET`. The interactivity endpoint refuses any request without a valid Slack signature, so poll buttons fail until this is set.

**Verify:**
```sh
curl -s -H "Authorization: Bearer $SLACK_BOT_TOKEN" https://slack.com/api/auth.test
# → "ok": true and the workspace name
```

Then run the `/api/cron/slack-users` cron once from **Vercel → Settings → Cron Jobs** (it also runs hourly). People & rates then marks anyone whose email doesn't match a Slack account as "not in Slack". They won't get alerts or receipts until it matches. When their Slack profile uses a different email (often a personal one), enter it on Home under "People not linked to Slack"; it's kept from then on.

**Receipts after meetings:** once a recorded meeting is processed, attendees, the organizer and (over the threshold) founders each get one DM, at the level of detail their role allows:
- Attendees: the meeting's total cost, scheduled vs actual time, decisions, action items, open questions, and three poll buttons (they need the Interactivity URL from step 3 above).
- Organizer: the same, plus speaking share by name and an attendance line in counts, never names.
- Founders, when the recorded cost is over the threshold: everything, plus the per-person breakdown and flags such as an unmatched participant or estimated rates.
- Unrecorded meetings over the threshold send only the organizer's receipt; 1:1s and small meetings send nothing. Nothing is sent for meetings that ended before the calendar was connected, or more than two days ago.

**The weekly digest:** founders get it at the day, time and timezone set in Settings (default Monday 08:00). With one founder it arrives as a DM. With two or more, create a private channel, invite the Meet Receipt app to it (`/invite @Meet Receipt`), and paste the channel ID (channel details → bottom of the About tab, starts with C) into Settings → digest channel; until then each founder gets a DM. The threshold menu in the digest uses the same Interactivity URL as the poll. The cron (`/api/cron/digest`) runs every 15 minutes and sends once per week.

**The poll:** one answer per person, anonymous by design: the table of who answered has no answers in it, and the table of answers has no people, times or ordering in it. Founders see only the counts, and only from three answers. Polls close 24 hours after the first receipt (`/api/cron/close-polls`, hourly); the result is then posted under each receipt if three or more people answered.

**What organizers will see:** when a meeting is created or grows so its scheduled cost passes the alert threshold (Settings, default $1,000), the organizer gets one DM with the meeting name, head count and approximate hourly cost, never per-person figures. Recurring meetings alert once per series. Nothing is sent about meetings that already existed when the calendar was first connected.

## 6. Recall.ai (meeting bot)

1. Sign up at [recall.ai](https://www.recall.ai/) in the **us-west-2** region. Pay-as-you-go: $0.50 per recording hour + $0.15 per hour for transcription, 5 free hours, no sandbox. Each bot-eligible meeting costs real money from the moment a bot joins.
2. **API Keys → Create** and copy it into `RECALL_API_KEY`. Set `RECALL_REGION=us-west-2`.
3. **Webhooks → Add endpoint**: `https://<your-domain>/api/recall/webhook`, subscribed to bot status change events.
4. Signing secret: on accounts created after 15 Dec 2025, create one under **Developers → API Keys & Secrets → Create Workspace Secret**. Recall only signs webhooks once a workspace secret exists. On older accounts, use the endpoint's signing secret. Either way it starts with `whsec_`; put it in `RECALL_WEBHOOK_SECRET`. Unsigned or wrongly signed webhooks get a 401.
5. New accounts keep recordings **forever** by default. The app asks for 7-day retention on every bot it creates, but also set the account-level retention in the dashboard.
6. Request the participant-email feature flag from Recall support if you want exact matching. Without it, the app matches display names to the roster.

**Verify:**
```sh
curl -s -H "Authorization: Token $RECALL_API_KEY" https://us-west-2.recall.ai/api/v1/bot/ | head -c 200
# → a JSON list (empty is fine), not a 401
```

**How bots behave:**
- The calendar cron books one bot per upcoming bot-eligible meeting (3+ internal people, Google Meet, no outside guests, not private, not opted out). It joins one minute before the start under the bot name from Settings and posts the consent message from Settings in the meeting chat. Google Meet limits that message to 500 characters, and Settings enforces it.
- Meetings created less than 10 minutes before they start get no bot, because Recall only guarantees bots booked at least 10 minutes ahead.
- If a meeting moves, shrinks below three people, gets an outside guest, is cancelled, or is opted out on its page, the scheduled bot is cancelled. If Recall refuses (for example right before the start), the page says so, and the cron keeps retrying until the meeting starts.
- When the bot is stuck in the waiting room, the organizer gets one Slack DM to admit it.
- If someone removes the bot, the meeting records the minute. If it is never admitted, the meeting is marked "not admitted". Either way the meeting keeps its scheduled cost.
- When a bot finishes, the app downloads its participant join/leave events and prices the meeting from who actually attended. Names it can't match to the roster show up on the meeting page under "Who was in the call". Match each one once and it's remembered.
- It then downloads the transcript and speaker timeline and deletes everything Recall stored for that bot (`POST /bot/{id}/delete_media/`). Deletion waits until both are safely stored; if anything fails, the calendar cron retries until Recall's 7-day retention runs out.
- Speaking share (seconds and percent per person, from the speaker timeline) is computed when the transcript arrives and again whenever a name is matched. A shared room microphone shows up as one speaker; the meeting page warns when one name holds over 80% of a meeting with five or more invitees.
- Transcripts are kept for the retention period in Settings (default 30 days), then a daily cron (`/api/cron/purge-transcripts`) deletes the text. Costs, attendance and meeting facts stay.

**To confirm on the first real recording** (slice 15): the docs don't spell out the transcript-only request shape, so check that bots record a transcript and participant events but **no video**. Also confirm the participant events link sits at `recordings[].media_shortcuts.participant_events.data.participant_events_download_url`, since the docs show two different paths. Both are in `src/adapters/real.ts`.

## 7. Anthropic (decision and action-item extraction)

1. Go to [console.anthropic.com](https://console.anthropic.com/) → **API Keys → Create key**, then copy it into `ANTHROPIC_API_KEY`.
2. Set a monthly spend limit under **Billing**. An hour of transcript is about 16k input tokens, so each recorded meeting costs roughly $0.05 at Claude Sonnet 5 rates ($2 / $10 per million input / output tokens).

**Verify:**
```sh
curl -s https://api.anthropic.com/v1/models -H "x-api-key: $ANTHROPIC_API_KEY" -H "anthropic-version: 2023-06-01" | head -c 200
```

Then run the contract test once. It sends a short sample transcript to the real API (a few cents) and checks the decision, owners, due date and open question come back:

```sh
RUN_LLM_CONTRACT=1 pnpm test tests/extraction.contract.test.ts
```

**How extraction behaves:**
- It runs right after Recall's "done" webhook is answered, from the stored transcript. The calendar cron picks up anything missed, three meetings per run.
- Model `claude-sonnet-5` at **medium** effort by default, with structured outputs so the reply must match the schema. Change them with `EXTRACTION_MODEL` and `EXTRACTION_EFFORT` (`low`, `medium` or `high`). On models that support it (Opus 5.5, Opus 5, Sonnet 5.5, Fable), a policy decline is retried on a fallback model in the same call. The meeting page names whichever model answered.
- Output that still fails the schema is rejected whole: the meeting shows "Extraction failed" and nothing partial is stored. Failures retry from the cron, three attempts in all.
- The prompt forbids any judgment of the meeting's value, and no field in the schema can carry one.
- Extractions are kept after the transcript is purged.

---

## Shakedown: the first two weeks for real (slice 15)

Everything above is tested against fakes. This is how you prove it against the real services, and capture real Recall payloads as test fixtures.

### 1. Connect and check
1. Finish steps 1–7, deploy to Vercel, and run `pnpm db:migrate` against production.
2. Run the read-only preflight with the same keys you gave Vercel in `.env.local` (production secrets can't be pulled back down; they come back as placeholders). Every line should be ✓; each ✗ names the step that fixes it:
   ```sh
   pnpm preflight
   ```
3. Sign in at `https://<your-domain>/login`, set rate bands on People & rates, and check Settings (threshold, digest time, timezone).

### 2. Capture one real meeting
1. In Vercel, add `RECALL_CAPTURE=1` and redeploy. The app then keeps raw Recall payloads (webhooks, the Retrieve Bot response, participant events, transcript, speaker timeline) in the `recall_capture` table.
2. Hold one real Google Meet with three or more colleagues, booked at least 10 minutes ahead. Admit the bot, talk for a few minutes, have one person leave early and rejoin, end the call.
3. Wait for the receipt DMs (up to ~15 minutes: Recall's accurate transcript lags the call). Then export it as a scrubbed fixture:
   ```sh
   pnpm tsx --env-file=.env.production.local scripts/capture-export.ts --list   # needs only DATABASE_URL, which pulls fine
   pnpm tsx --env-file=.env.production.local scripts/capture-export.ts --bot <recallBotId> --name first-real-meeting
   ```
   Names become "Speaker A", emails `speaker-a@example.test`, every spoken word "word", links and titles "redacted". The script refuses to write a file that still contains a name or email it saw, but read `fixtures/recall/first-real-meeting/fixture.json` yourself before committing it.
4. Run `pnpm test`. The fixture replays through the real pipeline (`tests/recall-fixtures.test.ts`). If it fails, the real payloads differ from the documented ones: that's the point. Fix the adapter, not the fixture.
5. Check against the captured `retrieveBot`, then tick these off:
   - [ ] The Retrieve Bot response has **no** `video_mixed` recording (we send `video_mixed_mp4: null`; Recall's docs allow it but don't spell out that it disables video). Also check the Recall dashboard shows no video for the bot.
   - [ ] The participant events link sits at `recordings[].media_shortcuts.participant_events.data.participant_events_download_url`, and the speaker timeline at `...participant_events.data.speaker_timeline_download_url`.
   - [ ] The transcript link sits at `recordings[].media_shortcuts.transcript.data.download_url`.
6. Remove `RECALL_CAPTURE` and redeploy. Delete the synthetic sample (`fixtures/recall/synthetic-sample`) once a real fixture is committed, and delete captured rows with `delete from recall_capture;`.

### 3. Two weeks of daily test meetings
1. In Google Calendar, create a 10-minute meeting every weekday for two weeks with a Google Meet link and two colleagues (three internal people in total, the minimum for a bot). Create it at least 10 minutes before the first one.
2. Each day: admit the bot, say something with a decision and an action item in it, answer the poll. Every Monday, check the digest includes last week's test meetings.
3. At the end, run the report and paste its output below:
   ```sh
   pnpm tsx --env-file=.env.production.local scripts/shakedown-report.ts --since <first day> --title "<test meeting title>"
   ```
   It gives the admit rate, name-match accuracy (automatic, by a founder, still unmatched), and a row per meeting: bot outcome, receipts, poll answers, extraction, digest inclusion.
4. Log every failure you saw as a follow-up issue (`.scratch/issues/`, next number), with the date, the meeting, what happened and what you expected. `.scratch/issues/16-shakedown-follow-ups.md` already lists the open questions from the build.

### Results

_Not run yet. Paste the `shakedown-report` output here, with the observed admit rate and name-match accuracy._

---

## Local development

```sh
pnpm install
createdb meet_receipt_dev && createdb meet_receipt_test
cp .env.example .env.local   # fill in step 1, plus step 2 to sign in
pnpm db:migrate
pnpm dev
pnpm test                    # uses meet_receipt_test, all external services faked
```

See the app with realistic data before Google is connected. This fills the local database with 12 weeks of demo meetings by running the real sync against a fake calendar (local databases only):

```sh
pnpm seed:demo
```

Replay a captured fixture through the real routes with every external service faked (dev only):

```sh
curl -s -X POST localhost:3000/api/dev/simulate -H 'content-type: application/json' -d '{"fixture":"smoke"}'
```

Fixtures live in `fixtures/replays/*.json`.

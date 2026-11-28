# Meet Receipt

A meeting-cost ledger for founders: every internal meeting priced from role rate bands, a visible bot for eligible Google Meet calls, a Slack receipt with decisions, action items, speaking share and an anonymous rating, and a Monday digest with annualized run rates for recurring series.

## Status

Built in vertical slices (see the build plan below). Done so far:

- **01 Foundation**: Next.js app, Postgres with migrations, founder-only Google sign-in against an allowlist, a settings page, fake adapters for Google, Recall, Slack and the LLM, and a dev-only fixture replay route.
- **02 Roster and rate bands**: People & rates page. Hourly rate bands (no salaries), Workspace-domain people internal automatically, contractors markable internal, inactive flag, and the single pricing rule: band rate × loaded multiplier, or the median band rate flagged "estimated" when unassigned.
- **03 Calendar ingestion**: a cron reads every internal calendar through a service account with domain-wide delegation (read-only), stores each meeting once, classifies it (priced, external, private, platform, bot-eligible) and prices it with rates frozen once it ends. 90-day backfill on first sync. The Meetings list is sortable by cost or date and filterable by person. `pnpm seed:demo` fills a local database with demo meetings.
- **04 Recurring series**: each series' repeat rule is read from Google (refreshed daily) to get meetings per year (weekdays = 260, weekly = 52; estimated from spacing if the rule can't be read). Yearly cost = average cost per meeting over the last 90 days × meetings per year, with a trend comparing the last 30 days to the 30 before. Recurring page, series detail, and meeting detail with the per-person breakdown.
- **05 Slack and pre-meeting alert**: hourly matching of roster people to Slack accounts by email (unmatched people flagged on People & rates). When an upcoming meeting is created or grows past the alert threshold, its organizer gets one DM with head count and approximate cost, never per-person figures. Recurring meetings alert once per series, again only if the cost rises; nothing is sent on the first calendar import. Every alert is logged.
- **06 Recall bot**: one scheduled Recall bot per upcoming bot-eligible meeting, joining a minute early with the consent message, transcript and participant events only, 7-day retention. Bots are cancelled when a meeting moves, stops being eligible, is cancelled or opted out (per meeting or per series, from the meeting page). Signed, idempotent status webhooks drive the bot's state, nudge the organizer to admit it from the waiting room, and record kicked and not-admitted outcomes. Also fixes moved one-off meetings being stored twice.
- **07 Attendance and actual cost**: when a bot finishes, Recall's participant events become per-person attendance (rejoins and second devices merged, early joins and overruns counted) and actual cost at the frozen rates. Display names are matched to the roster by email, exact name, saved alias, then a strict fuzzy match; unmatched names flag the meeting and become to-dos, and matching one saves an alias and re-prices every meeting with that name. Kicked or not-admitted meetings keep scheduled cost as actual. Lists and series use actual cost where measured.
- **08 Transcript and retention**: after attendance, the transcript and speaker timeline are stored with an expiry (Settings retention, max 30 days), then everything at Recall is deleted, only once both are stored. Failures retry until Recall's own 7-day window passes. Kicked or not-admitted meetings skip the transcript but still delete at Recall. A daily cron clears expired transcript text and keeps costs and attendance. Founders see the transcript on the meeting page, speakers named through the roster matches.
- **09 Extraction**: once a transcript is stored, Claude (claude-opus-5-5, structured outputs, server-side refusal fallback) extracts decisions, action items with owners and stated due dates, open questions, topics with rough time share, and a neutral summary. Owners resolve to roster people where possible. Output that fails the schema is rejected whole and the meeting shows "extraction failed"; failures retry from the cron, three attempts in all. Runs right after the webhook's response, with the calendar cron as backup. No field anywhere says whether a meeting was worth it. Extractions outlive the 30-day transcript.
- **10 Speaking share**: seconds spoken and share per matched person from the stored speaker timeline, plus one "unmatched voices" bucket; shares always add up to exactly 100%. A person's overlapping segments count once. Matching a name on the meeting page moves that voice to the person. When one named person holds over 80% in a meeting of five or more invitees, the page warns it's probably a shared room microphone. Founders see it by name on the meeting page; it is in no list or attendee-facing data. Kept after the transcript is purged.
- **11 Receipts**: after a recorded meeting is processed (and its extraction is done, or out of retries), Slack DMs go out. Attendees get the total, scheduled vs actual, decisions, action items, open questions and poll buttons. The organizer also gets named speaking share and an attendance line in counts only ("Started 6 minutes late, 1 person left before the end"). Founders get an alert with the per-person breakdown and flags when the recorded cost is over the threshold. The organizer of any meeting over the threshold gets a receipt even without a bot; 1:1s and other small unrecorded meetings get nothing. Each person gets the most complete version they're entitled to, once, logged as an alert row and listed on the meeting page. Meetings that ended before the calendar was connected never send.
- **12 Anonymous poll**: the receipt's three buttons go to `/api/slack/interactivity` (Slack-signed, 5-minute replay window). Who answered goes in `poll_response`; what was answered goes in `poll_vote`, which has no person column, no timestamp and a random id, so the two can't be lined up. One answer per person; a second click changes nothing. Results show on the meeting page only from three answers. Polls open with the first receipt and close 24 hours later (hourly cron); late clicks get "This poll has closed", and with three or more answers the result is posted in each receipt's thread.
- **13 Weekly digest**: at the digest day and time in the org's timezone (Settings; checked every 15 minutes, never sent more than a day late), founders get last week's total with the change on the week before and how much was recorded, the last-90-days total and the top five series' share, the five most expensive meetings, the top three series by yearly run rate with month-over-month trend, the biggest scheduled-vs-actual gaps, poll ratings lowest first (three answers or more), people without a band and unmatched names. Every section says so when it's empty, and calendar-only weeks are labeled "scheduled, not observed". A menu in the message changes the alert threshold (founders only). Two or more founders with a digest channel set: one post to that private channel; otherwise a DM to each founder. One send per period, recorded in `digest_run`.

## Run it

See [SETUP.md](SETUP.md) for every credential and console step. Short version:

```sh
pnpm install
createdb meet_receipt_dev && createdb meet_receipt_test
cp .env.example .env.local   # fill in at least APP_URL, SESSION_SECRET, FOUNDER_EMAILS
pnpm db:migrate && pnpm dev
pnpm test
```

## Layout

- `src/app`: pages and route handlers. Inbound routes (webhooks, crons, Slack interactivity) are the test seam.
- `src/adapters`: the only code that talks to Google, Recall, Slack or Anthropic. `fakes.ts` replaces all of them in tests and replays.
- `src/db`: Drizzle schema and client. Migrations live in `drizzle/`.
- `fixtures/replays`: captured request sequences for `POST /api/dev/simulate`.
- `tests`: drive the app through its routes against a real Postgres with faked external services.
- `docs/`: the product overview, published via GitHub Pages.

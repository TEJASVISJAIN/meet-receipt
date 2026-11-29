/**
 * Checks every credential Meet Receipt needs, against the real services, before the shakedown.
 *   pnpm preflight                       (uses .env.local)
 *   vercel env pull .env.production.local && pnpm tsx --env-file=.env.production.local scripts/preflight.ts
 * Read-only: lists, never creates. Each failure names the SETUP.md step that fixes it.
 */
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { realAdapters } from "@/adapters/real";
import { calendarsToPoll } from "@/lib/calendar-access";
import { extractionEffort, extractionModel } from "@/lib/extraction-schema";
import { decryptSecret, encryptSecret } from "@/lib/token-crypto";

type Result = { step: string; check: string; ok: boolean; detail: string };
const results: Result[] = [];
const has = (name: string) => Boolean(process.env[name]?.trim());

async function check(step: string, name: string, run: () => Promise<string>) {
  try {
    results.push({ step, check: name, ok: true, detail: await run() });
  } catch (error) {
    results.push({ step, check: name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
}
function requireVars(...names: string[]) {
  const missing = names.filter((name) => !has(name));
  if (missing.length) throw new Error(`not set: ${missing.join(", ")}`);
}

async function main() {
  await check("1", "App basics", async () => {
    requireVars("APP_URL", "SESSION_SECRET", "FOUNDER_EMAILS", "CRON_SECRET");
    if ((process.env.SESSION_SECRET ?? "").length < 32) throw new Error("SESSION_SECRET is shorter than 32 characters");
    if (!process.env.APP_URL!.startsWith("https://") && !process.env.APP_URL!.includes("localhost")) throw new Error("APP_URL should be https:// in production");
    return `APP_URL ${process.env.APP_URL}`;
  });

  await check("3", "Database and migrations", async () => {
    requireVars("DATABASE_URL");
    const journal = JSON.parse(readFileSync(path.join(process.cwd(), "drizzle/meta/_journal.json"), "utf8")) as { entries: unknown[] };
    const [{ applied }] = await db.execute<{ applied: number }>(sql`select count(*)::int as applied from drizzle.__drizzle_migrations`);
    if (applied < journal.entries.length) throw new Error(`${applied} of ${journal.entries.length} migrations applied; run pnpm db:migrate`);
    return `${applied} migrations applied`;
  });

  await check("2", "Google sign-in client", async () => {
    requireVars("GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET");
    return "client configured (sign in at /login to confirm the redirect URI)";
  });

  if (process.env.CALENDAR_ACCESS === "connected") {
    await check("4", "Calendar access (connected calendars)", async () => {
      requireVars("TOKEN_ENCRYPTION_KEY", "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET");
      decryptSecret(encryptSecret("check"));
      const targets = await calendarsToPoll();
      if (targets.length === 0) throw new Error("no calendar connected yet: sign in and use \"Connect your Google Calendar\" on Home");
      const now = new Date();
      for (const target of targets) {
        await realAdapters.calendar.listEvents(target.email, { timeMin: now.toISOString(), timeMax: new Date(now.getTime() + 7 * 86_400_000).toISOString() }, target.auth);
      }
      return `${targets.length} connected calendar(s) readable`;
    });
  } else {
    await check("4", "Calendar access (domain-wide delegation)", async () => {
      requireVars("GOOGLE_SERVICE_ACCOUNT_KEY", "GOOGLE_WORKSPACE_DOMAIN");
      const founder = process.env.FOUNDER_EMAILS!.split(",")[0].trim();
      const now = new Date();
      const events = await realAdapters.calendar.listEvents(founder, { timeMin: now.toISOString(), timeMax: new Date(now.getTime() + 7 * 86_400_000).toISOString() });
      return `read ${events.length} events in the next 7 days from the first founder's calendar`;
    });
  }

  await check("5", "Slack bot token", async () => {
    requireVars("SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET");
    const users = await realAdapters.slack.listUsers();
    const withEmail = users.filter((user) => user.email && !user.isBot && !user.deleted).length;
    if (withEmail === 0) throw new Error("users.list returned no emails; add the users:read.email scope and reinstall the app");
    return `${withEmail} Slack members with emails`;
  });

  await check("6", "Recall API key and webhook secret", async () => {
    requireVars("RECALL_API_KEY", "RECALL_WEBHOOK_SECRET");
    if (!process.env.RECALL_WEBHOOK_SECRET!.startsWith("whsec_")) throw new Error("RECALL_WEBHOOK_SECRET should start with whsec_");
    const region = process.env.RECALL_REGION || "us-west-2";
    const response = await fetch(`https://${region}.recall.ai/api/v1/bot/?page_size=1`, { headers: { authorization: `Token ${process.env.RECALL_API_KEY}`, accept: "application/json" } });
    if (!response.ok) throw new Error(`Recall answered ${response.status} in ${region}; check the key and RECALL_REGION`);
    return `key works in ${region}`;
  });

  await check("7", "Anthropic API key", async () => {
    requireVars("ANTHROPIC_API_KEY");
    const client = new Anthropic();
    const model = await client.models.retrieve(extractionModel());
    return `${model.id} available, effort ${extractionEffort()}`;
  });

  results.sort((a, b) => Number(a.step) - Number(b.step));
  for (const result of results) console.log(`${result.ok ? "✓" : "✗"} Step ${result.step} · ${result.check}: ${result.detail}`);
  const failed = results.filter((result) => !result.ok);
  console.log(failed.length ? `\n${failed.length} to fix. Each line names the SETUP.md step.` : "\nEverything Meet Receipt needs is connected.");
  if (process.env.RECALL_CAPTURE === "1") console.log("RECALL_CAPTURE=1: raw Recall payloads are being kept for fixtures. Turn it off after the first captured meeting.");
  process.exit(failed.length ? 1 : 0);
}

main();

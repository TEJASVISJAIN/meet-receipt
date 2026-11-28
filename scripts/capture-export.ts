/**
 * Turns a captured real meeting into a committed test fixture (shakedown, slice 15).
 *   pnpm capture:export --list
 *   pnpm capture:export --bot <recallBotId> --name first-real-meeting
 * Reads the recall_capture rows written while RECALL_CAPTURE=1, scrubs names, emails, words and links,
 * and writes fixtures/recall/<name>/fixture.json. Point DATABASE_URL at the database that captured it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { asc, count, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { recallCapture } from "@/db/schema";
import { scrubCapture } from "@/lib/fixture-scrub";
import { getSettings } from "@/lib/settings";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  if (process.argv.includes("--list")) {
    const bots = await db.select({ recallBotId: recallCapture.recallBotId, payloads: count() }).from(recallCapture).groupBy(recallCapture.recallBotId);
    if (bots.length === 0) console.log("Nothing captured yet. Set RECALL_CAPTURE=1 where the app runs, then hold a recorded meeting.");
    for (const bot of bots) console.log(`${bot.recallBotId}  ${bot.payloads} payloads`);
    return;
  }
  const recallBotId = arg("bot");
  const name = arg("name");
  if (!recallBotId || !name || !/^[a-z0-9-]+$/.test(name)) {
    console.error("Usage: pnpm capture:export --bot <recallBotId> --name <lowercase-dashed-name>   (or --list)");
    process.exit(1);
  }
  const rows = await db.select({ kind: recallCapture.kind, body: recallCapture.body }).from(recallCapture).where(eq(recallCapture.recallBotId, recallBotId)).orderBy(asc(recallCapture.id));
  if (rows.length === 0) throw new Error(`No captured payloads for bot ${recallBotId}.`);
  const { botName } = await getSettings();
  const fixture = scrubCapture(rows, { keepNames: [botName] });
  const missing = (["participantEvents", "transcript", "speakerTimeline"] as const).filter((key) => fixture[key].length === 0);
  const dir = path.join(process.cwd(), "fixtures", "recall", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "fixture.json"), `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`Wrote ${path.relative(process.cwd(), dir)}/fixture.json: ${fixture.webhooks.length} webhooks, ${fixture.participantEvents.length} participant events, ${fixture.transcript.length} transcript blocks.`);
  if (missing.length) console.log(`Missing: ${missing.join(", ")}. Was processing finished when you exported?`);
  console.log("Read it through before committing: scrubbing is automatic, but you are the last check.");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });

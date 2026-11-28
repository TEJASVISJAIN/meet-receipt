import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { adapters, setAdapters } from "@/adapters";
import { fakes, installFakeAdapters } from "@/adapters/fakes";
import { replayableRoutes } from "@/lib/replay-routes";

const replayFixture = z.object({
  description: z.string().optional(),
  steps: z.array(
    z.object({
      method: z.enum(["GET", "POST", "PUT", "DELETE"]),
      path: z.string(),
      headers: z.record(z.string(), z.string()).optional(),
      body: z.unknown().optional(),
    }),
  ),
});

function isProduction() {
  return process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production";
}

/**
 * Dev-only: replays a captured fixture from fixtures/replays through the same route handlers
 * Google, Recall, Slack and cron hit, with every external service swapped for a fake.
 */
export async function POST(request: NextRequest) {
  if (isProduction()) return new NextResponse(null, { status: 404 });

  const { fixture } = z.object({ fixture: z.string().regex(/^[a-z0-9-]+$/) }).catch({ fixture: "" }).parse(await request.json());
  const loaded = fixture ? await loadFixture(fixture) : null;
  if (!loaded) return NextResponse.json({ error: "fixture not found" }, { status: 404 });

  const previous = adapters();
  installFakeAdapters();
  try {
    const steps = [];
    for (const step of loaded.steps) {
      const handler = replayableRoutes[step.path]?.[step.method];
      if (!handler) {
        steps.push({ method: step.method, path: step.path, status: 404, body: { error: "route not replayable" } });
        continue;
      }
      const body = step.body === undefined ? undefined : JSON.stringify(step.body);
      const headers = new Headers(step.headers);
      if (body !== undefined) headers.set("content-type", "application/json");
      authenticateAsOutsideWorld(step.path, headers, body ?? "");
      const response = await handler(new NextRequest(new URL(step.path, request.url), { method: step.method, headers, body }));
      steps.push({ method: step.method, path: step.path, status: response.status, body: await readBody(response) });
    }
    return NextResponse.json({ fixture, steps, ...sideEffects() });
  } finally {
    setAdapters(previous);
  }
}

/** Adds what Vercel cron, Recall and Slack would send, so replayed steps pass the same checks as real ones. */
function authenticateAsOutsideWorld(path: string, headers: Headers, body: string) {
  if (path.startsWith("/api/cron/") && process.env.CRON_SECRET) headers.set("authorization", `Bearer ${process.env.CRON_SECRET}`);
  const secret = process.env.RECALL_WEBHOOK_SECRET;
  if (path === "/api/recall/webhook" && secret?.startsWith("whsec_")) {
    const id = `replay_${randomUUID()}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${timestamp}.${body}`).digest("base64");
    headers.set("webhook-id", id);
    headers.set("webhook-timestamp", timestamp);
    headers.set("webhook-signature", `v1,${signature}`);
  }
  const slackSecret = process.env.SLACK_SIGNING_SECRET;
  if (path === "/api/slack/interactivity" && slackSecret) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    headers.set("x-slack-request-timestamp", timestamp);
    headers.set("x-slack-signature", `v0=${createHmac("sha256", slackSecret).update(`v0:${timestamp}:${body}`).digest("hex")}`);
  }
}

async function loadFixture(name: string) {
  try {
    const file = path.join(process.cwd(), "fixtures", "replays", `${name}.json`);
    return replayFixture.parse(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return null;
  }
}

async function readBody(response: Response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** What the fakes received during the replay, omitted when empty. */
function sideEffects() {
  const recorded = { slackDms: fakes.slack.sentDms, recallBots: fakes.recall.createdBots };
  return Object.fromEntries(Object.entries(recorded).filter(([, items]) => items.length > 0));
}

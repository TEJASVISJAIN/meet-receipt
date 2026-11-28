import type { NextRequest } from "next/server";
import * as calendarCron from "@/app/api/cron/calendar/route";
import * as health from "@/app/api/health/route";
import * as purgeTranscripts from "@/app/api/cron/purge-transcripts/route";
import * as slackUsersCron from "@/app/api/cron/slack-users/route";
import * as recallWebhook from "@/app/api/recall/webhook/route";

type Handler = (request: NextRequest) => Promise<Response> | Response;
type RouteModule = Partial<Record<"GET" | "POST" | "PUT" | "DELETE", Handler>>;

/**
 * Routes the outside world calls (webhooks, crons, Slack interactivity) that a replay
 * fixture may target. Each slice registers its inbound routes here.
 */
export const replayableRoutes: Record<string, RouteModule> = {
  "/api/health": health,
  "/api/cron/calendar": calendarCron,
  "/api/cron/slack-users": slackUsersCron,
  "/api/cron/purge-transcripts": purgeTranscripts,
  "/api/recall/webhook": recallWebhook,
};

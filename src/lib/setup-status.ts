import { and, count, eq, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { calendarConnection, person, rateBand } from "@/db/schema";
import { calendarAccessMode } from "./calendar-access";
import { getSettings } from "./settings";

const SETUP_DOC = "https://github.com/TEJASVISJAIN/meet-receipt/blob/main/SETUP.md";

export interface SetupStep {
  id: string;
  title: string;
  done: boolean;
  /** One line: what's missing, or what it unlocks. */
  detail: string;
  /** Where to fix it: a page in the app, or the setup guide for keys added in Vercel. */
  action: { label: string; href: string; external?: boolean } | null;
  optional?: boolean;
}

/**
 * What still stands between the founder and a working Meet Receipt, read from the app's own state.
 * Keys added in Vercel are only checked for presence here; `pnpm preflight` checks they work.
 */
export async function setupStatus(): Promise<SetupStep[]> {
  const mode = calendarAccessMode();
  const [{ timezone, botMinInternal }, [{ bands }], [{ colleagues }], [{ calendars }]] = await Promise.all([
    getSettings(),
    db.select({ bands: count() }).from(rateBand),
    db.select({ colleagues: count() }).from(person).where(and(eq(person.active, true), eq(person.isInternal, true))),
    db.select({ calendars: count() }).from(calendarConnection).where(isNull(calendarConnection.revokedAt)),
  ]);
  const has = (...names: string[]) => names.every((name) => Boolean(process.env[name]?.trim()));

  return [
    mode === "connected"
      ? {
          id: "calendar",
          title: "Connect your Google Calendar",
          done: calendars > 0,
          detail: calendars > 0 ? `${calendars} connected. Every meeting on it is priced.` : "Nothing is priced until Meet Receipt can read the calendar your invites arrive on.",
          action: calendars > 0 ? null : { label: "Connect below", href: "#calendars" },
        }
      : {
          id: "calendar",
          title: "Give Meet Receipt read-only access to calendars",
          done: has("GOOGLE_SERVICE_ACCOUNT_KEY"),
          detail: "A service account with Workspace domain-wide delegation reads everyone's calendar.",
          action: { label: "Setup guide, step 4", href: `${SETUP_DOC}#4-google-service-account-with-domain-wide-delegation-calendar-reading`, external: true },
        },
    {
      id: "bands",
      title: "Create rate bands",
      done: bands > 0,
      detail: bands > 0 ? `${bands} band${bands === 1 ? "" : "s"}. Costs use these.` : "An hourly cost per role, like Engineer at $90. Without them every cost is $0.",
      action: bands > 0 ? null : { label: "People & rates", href: "/people" },
    },
    {
      id: "colleagues",
      title: "Add colleagues and mark them internal",
      done: colleagues >= botMinInternal,
      detail: `${colleagues} internal so far. A meeting gets a recording bot with ${botMinInternal} or more internal people and no outsiders (change it in Settings).`,
      action: colleagues >= botMinInternal ? null : { label: "People & rates", href: "/people" },
    },
    {
      id: "timezone",
      title: "Set your timezone",
      done: timezone !== "UTC",
      detail: timezone !== "UTC" ? `${timezone}.` : "Still UTC, so dates, the week and the Monday digest are off for you.",
      action: timezone !== "UTC" ? null : { label: "Settings", href: "/settings" },
    },
    {
      id: "recall",
      title: "Connect the recording bot (Recall)",
      done: has("RECALL_API_KEY", "RECALL_WEBHOOK_SECRET"),
      detail: "Joins eligible Google Meet calls to take attendance and a transcript. No video.",
      action: has("RECALL_API_KEY", "RECALL_WEBHOOK_SECRET") ? null : { label: "Setup guide, step 6", href: `${SETUP_DOC}#6-recallai-meeting-bot`, external: true },
    },
    {
      id: "anthropic",
      title: "Connect Claude for decisions and action items",
      done: has("ANTHROPIC_API_KEY"),
      detail: "Reads each transcript for what was decided, who's doing what, and what's still open.",
      action: has("ANTHROPIC_API_KEY") ? null : { label: "Setup guide, step 7", href: `${SETUP_DOC}#7-anthropic-decision-and-action-item-extraction`, external: true },
    },
    {
      id: "slack",
      title: "Send receipts in Slack",
      done: has("SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET"),
      detail: "Receipts, the poll and the Monday digest arrive as DMs. Everything else works without it.",
      action: has("SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET") ? null : { label: "Setup guide, step 5", href: `${SETUP_DOC}#5-slack-app`, external: true },
      optional: true,
    },
  ];
}

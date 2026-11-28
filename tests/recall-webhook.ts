import { createHmac } from "node:crypto";
import { request } from "./http";

/** A Recall workspace secret: "whsec_" + base64 key. */
export const RECALL_SECRET = `whsec_${Buffer.from("test-recall-signing-key-0123456789").toString("base64")}`;

let sequence = 0;

/**
 * Builds a signed Recall bot status webhook the way Recall documents it:
 * HMAC-SHA256 over `${id}.${timestamp}.${body}`, base64, sent as "v1,<sig>".
 */
export function recallWebhook(
  event: string,
  botId: string,
  options: { subCode?: string | null; at?: string; id?: string; headerPrefix?: "webhook" | "svix"; secret?: string; timestamp?: number; metadata?: Record<string, string> } = {},
) {
  const id = options.id ?? `msg_${++sequence}`;
  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
  const body = JSON.stringify({
    event,
    data: {
      data: { code: event.replace(/^bot\./, ""), sub_code: options.subCode ?? null, updated_at: options.at ?? new Date().toISOString() },
      bot: { id: botId, metadata: options.metadata ?? {} },
    },
  });
  const key = Buffer.from((options.secret ?? RECALL_SECRET).replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  const prefix = options.headerPrefix ?? "webhook";
  const req = request("/api/recall/webhook", { method: "POST" });
  return new (req.constructor as typeof Request)(req.url, {
    method: "POST",
    headers: { "content-type": "application/json", [`${prefix}-id`]: id, [`${prefix}-timestamp`]: timestamp, [`${prefix}-signature`]: `v1,${signature}` },
    body,
  });
}

/** Signs an exact Recall webhook body, for replaying captured payloads unchanged. */
export function signedRecallBody(body: string, id = `msg_${++sequence}`) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(RECALL_SECRET.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  const req = request("/api/recall/webhook", { method: "POST" });
  return new (req.constructor as typeof Request)(req.url, {
    method: "POST",
    headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` },
    body,
  });
}

import type { RecallParticipantEvent } from "@/adapters/types";

let participantSequence = 100;
const participantIds = new Map<string, number>();

/**
 * Participant events in Recall's file format. Each stretch is [displayName, joinedAt, leftAt];
 * a name keeps the same participant id unless `newId` is set (a second device or a fresh join).
 */
export function participantEvents(stretches: [name: string, joined: string, left: string | null, options?: { newId?: boolean; email?: string }][], recordingStart = stretches[0]?.[1]) {
  const events: RecallParticipantEvent[] = [];
  for (const [name, joined, left, options] of stretches) {
    if (options?.newId || !participantIds.has(name)) participantIds.set(name, ++participantSequence);
    const participant = { id: participantIds.get(name)!, name, is_host: false, platform: "desktop", email: options?.email ?? null };
    const at = (iso: string) => ({ absolute: iso, relative: (Date.parse(iso) - Date.parse(recordingStart!)) / 1000 });
    events.push({ id: `pe_${events.length}`, action: "join", participant, timestamp: at(joined) });
    if (left) events.push({ id: `pe_${events.length}`, action: "leave", participant, timestamp: at(left) });
  }
  return events.sort((a, b) => Date.parse(a.timestamp.absolute) - Date.parse(b.timestamp.absolute));
}

import type { RecallSpeakerSegment, RecallTranscriptBlock } from "@/adapters/types";

type Line = [speaker: string, startSeconds: number, endSeconds: number, text: string];

/** Recall transcript and speaker timeline files for lines spoken at seconds into the recording. */
export function transcriptFiles(lines: Line[], recordingStart: string) {
  const ids = new Map<string, number>();
  const participant = (name: string) => {
    if (!ids.has(name)) ids.set(name, 500 + ids.size);
    return { id: ids.get(name)!, name, is_host: false, platform: "desktop", email: null };
  };
  const at = (seconds: number) => ({ absolute: new Date(Date.parse(recordingStart) + seconds * 1000).toISOString(), relative: seconds });
  const transcript: RecallTranscriptBlock[] = lines.map(([speaker, start, end, text]) => {
    const words = text.split(" ");
    const step = (end - start) / words.length;
    return {
      participant: participant(speaker),
      language_code: "en",
      words: words.map((word, index) => ({ text: word, start_timestamp: at(start + index * step), end_timestamp: at(start + (index + 1) * step) })),
    };
  });
  const speakerTimeline: RecallSpeakerSegment[] = lines.map(([speaker, start, end]) => ({ participant: participant(speaker), start_timestamp: at(start), end_timestamp: at(end) }));
  return { transcript, speakerTimeline };
}

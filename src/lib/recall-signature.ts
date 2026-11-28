import { createHmac, timingSafeEqual } from "node:crypto";

/** Recall documents no tolerance; five minutes is the Standard Webhooks convention it follows. */
const TOLERANCE_SECONDS = 5 * 60;

/**
 * Verifies a Recall webhook signed with a workspace secret ("whsec_" + base64 key):
 * HMAC-SHA256 over `${id}.${timestamp}.${rawBody}`, base64, sent as one or more space-separated
 * "v1,<signature>" values. New accounts send webhook-* headers; older accounts send svix-*.
 */
export function verifyRecallSignature(headers: Headers, rawBody: string, secret: string, now = new Date()): { ok: true; messageId: string } | { ok: false } {
  const header = (name: string) => headers.get(`webhook-${name}`) ?? headers.get(`svix-${name}`);
  const messageId = header("id");
  const timestamp = header("timestamp");
  const signatures = header("signature");
  if (!messageId || !timestamp || !signatures || !secret.startsWith("whsec_")) return { ok: false };

  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt) || Math.abs(now.getTime() / 1000 - sentAt) > TOLERANCE_SECONDS) return { ok: false };

  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const expected = createHmac("sha256", key).update(`${messageId}.${timestamp}.${rawBody}`).digest();
  const matches = signatures.split(" ").some((entry) => {
    const [version, value] = entry.split(",");
    if (version !== "v1" || !value) return false;
    const presented = Buffer.from(value, "base64");
    return presented.length === expected.length && timingSafeEqual(presented, expected);
  });
  return matches ? { ok: true, messageId } : { ok: false };
}

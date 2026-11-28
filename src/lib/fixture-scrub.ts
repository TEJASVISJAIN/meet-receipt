/**
 * Turns raw captured Recall payloads into a fixture that is safe to commit: people become "Speaker A",
 * emails become speaker-a@example.test, spoken words become "word", links and titles are redacted.
 * Structure, ids, timings and event order are kept, because that's what the tests exercise.
 */

export interface RecallFixture {
  source: "captured" | "synthetic";
  note: string;
  webhooks: unknown[];
  retrieveBot: unknown | null;
  participantEvents: unknown[];
  transcript: unknown[];
  speakerTimeline: unknown[];
}

export interface CaptureRow {
  kind: "webhook" | "retrieve_bot" | "participant_events" | "transcript" | "speaker_timeline";
  body: unknown;
}

const URL_PATTERN = /^https?:\/\//i;
const EMAIL_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const REDACTED_KEYS = new Set(["title", "meeting_title", "bot_name_override", "chat_message", "message"]);

function letterFor(index: number): string {
  let label = "";
  let rest = index;
  do {
    label = String.fromCharCode(65 + (rest % 26)) + label;
    rest = Math.floor(rest / 26) - 1;
  } while (rest >= 0);
  return label;
}

/** Every participant name and email seen anywhere in the capture, so all occurrences map the same way. */
function collectIdentities(rows: CaptureRow[], keepNames: string[]) {
  const names = new Map<string, string>();
  const emails = new Map<string, string>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (record.participant && typeof record.participant === "object") {
      const participant = record.participant as { name?: unknown; email?: unknown };
      if (typeof participant.name === "string" && participant.name.trim() && !keepNames.includes(participant.name) && !names.has(participant.name)) {
        names.set(participant.name, `Speaker ${letterFor(names.size)}`);
      }
      if (typeof participant.email === "string" && participant.email && !emails.has(participant.email.toLowerCase())) {
        const alias = names.get(String(participant.name)) ?? `Speaker ${letterFor(names.size + emails.size)}`;
        emails.set(participant.email.toLowerCase(), `${alias.toLowerCase().replace(/\s+/g, "-")}@example.test`);
      }
    }
    Object.values(record).forEach(visit);
  };
  rows.forEach((row) => visit(row.body));
  return { names, emails };
}

export function scrubCapture(rows: CaptureRow[], options: { keepNames?: string[]; note?: string } = {}): RecallFixture {
  const keepNames = options.keepNames ?? [];
  const { names, emails } = collectIdentities(rows, keepNames);

  const scrub = (value: unknown, key?: string): unknown => {
    if (Array.isArray(value)) return value.map((item) => scrub(item, key));
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const isWord = typeof record.text === "string" && ("start_timestamp" in record || "end_timestamp" in record);
      return Object.fromEntries(
        Object.entries(record).map(([field, inner]) => {
          if (isWord && field === "text") return [field, "word"];
          if (field === "metadata" && inner && typeof inner === "object") return [field, Object.fromEntries(Object.keys(inner).map((metaKey) => [metaKey, "redacted"]))];
          return [field, scrub(inner, field)];
        }),
      );
    }
    if (typeof value !== "string") return value;
    if (key && REDACTED_KEYS.has(key)) return "redacted";
    if (URL_PATTERN.test(value)) return "https://example.test/redacted";
    if (names.has(value)) return names.get(value);
    const email = emails.get(value.toLowerCase());
    if (email) return email;
    if (EMAIL_PATTERN.test(value)) return value.replace(new RegExp(EMAIL_PATTERN, "g"), "someone@example.test");
    let replaced = value;
    for (const [real, alias] of names) if (real.length >= 3) replaced = replaced.split(real).join(alias);
    return replaced;
  };

  const bodies = (kind: CaptureRow["kind"]) => rows.filter((row) => row.kind === kind).map((row) => scrub(row.body));
  const latest = (kind: CaptureRow["kind"]) => bodies(kind).at(-1) ?? null;
  const fixture: RecallFixture = {
    source: "captured",
    note: options.note ?? "Captured from a real meeting and scrubbed by pnpm capture:export.",
    webhooks: bodies("webhook"),
    retrieveBot: latest("retrieve_bot"),
    participantEvents: (latest("participant_events") as unknown[] | null) ?? [],
    transcript: (latest("transcript") as unknown[] | null) ?? [],
    speakerTimeline: (latest("speaker_timeline") as unknown[] | null) ?? [],
  };

  // Belt and braces: refuse to hand back anything that still contains a real name or email.
  const text = JSON.stringify(fixture);
  const leaked = [...names.keys(), ...emails.keys()].filter((identity) => identity.length >= 3 && text.toLowerCase().includes(identity.toLowerCase()));
  if (leaked.length) throw new Error(`Scrubbing left ${leaked.length} identifying value(s) in the fixture; not writing it.`);
  return fixture;
}

/** Moves every ISO timestamp in a fixture by `deltaMs`, so a capture can replay at any test time. */
export function shiftTimestamps<T>(value: T, deltaMs: number): T {
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
  const walk = (inner: unknown): unknown => {
    if (Array.isArray(inner)) return inner.map(walk);
    if (inner && typeof inner === "object") return Object.fromEntries(Object.entries(inner).map(([field, item]) => [field, walk(item)]));
    if (typeof inner === "string" && iso.test(inner)) return new Date(Date.parse(inner) + deltaMs).toISOString();
    return inner;
  };
  return walk(value) as T;
}

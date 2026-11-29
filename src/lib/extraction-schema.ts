import { z } from "zod";

/**
 * Which Claude model reads transcripts, and how hard it thinks. Set in the environment so they can change
 * without a code change: EXTRACTION_MODEL (default claude-sonnet-5) and EXTRACTION_EFFORT (low, medium or
 * high; default medium). Extraction is a summarizing task, so medium or low is usually enough.
 */
export type ExtractionEffort = "low" | "medium" | "high";

export function extractionModel(): string {
  return process.env.EXTRACTION_MODEL?.trim() || "claude-sonnet-5";
}

export function extractionEffort(): ExtractionEffort {
  const value = process.env.EXTRACTION_EFFORT?.trim();
  return value === "low" || value === "high" ? value : "medium";
}

/** Models that support the server-side refusal fallback (`fallbacks: "default"`); others run without it. */
export const MODELS_WITH_SERVER_FALLBACK = new Set(["claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-1", "claude-fable-5-2"]);

/**
 * The shape the model must return, enforced by structured outputs. Kept to plain types the API's
 * JSON schema support accepts; the stricter checks live in `validateExtraction`.
 *
 * There is deliberately no field for whether the meeting was worth it, could have been async, or
 * should exist at all: the product never issues that verdict.
 */
export const ExtractionOutput = z.object({
  summary: z.string().describe("One neutral paragraph: what was discussed and what came out of it."),
  decisions: z.array(z.object({ text: z.string().describe("A decision the group made, in one sentence.") })),
  actionItems: z.array(
    z.object({
      text: z.string().describe("The task, in one sentence starting with a verb."),
      owner: z.string().nullable().describe("Full name of the person who took it on, spelled as in the attendee list when they are on it; null if nobody took it on."),
      dueDate: z.string().nullable().describe("YYYY-MM-DD, only when a due date or day was stated; resolve relative days against the meeting date. Otherwise null."),
    }),
  ),
  openQuestions: z.array(z.object({ text: z.string().describe("A question raised and left unanswered.") })),
  topics: z.array(
    z.object({
      name: z.string().describe("A short topic name, two to five words."),
      sharePercent: z.number().describe("Rough share of the meeting's time spent on it, 0 to 100. All topics together sum to about 100."),
    }),
  ),
});

export type ExtractionOutput = z.infer<typeof ExtractionOutput>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The schema plus the checks structured outputs can't express. Anything failing is rejected whole. */
export const validateExtraction = ExtractionOutput.superRefine((value, context) => {
  if (!value.summary.trim()) context.addIssue({ code: "custom", path: ["summary"], message: "summary is empty" });
  value.actionItems.forEach((item, index) => {
    if (item.dueDate !== null && (!ISO_DATE.test(item.dueDate) || Number.isNaN(Date.parse(item.dueDate)))) {
      context.addIssue({ code: "custom", path: ["actionItems", index, "dueDate"], message: "due date is not YYYY-MM-DD" });
    }
  });
  value.topics.forEach((topic, index) => {
    if (!(topic.sharePercent >= 0 && topic.sharePercent <= 100)) {
      context.addIssue({ code: "custom", path: ["topics", index, "sharePercent"], message: "share is outside 0-100" });
    }
  });
});

export const EXTRACTION_SYSTEM_PROMPT = `You read the transcript of an internal company meeting and record what it produced.

Report only what the transcript supports:
- decisions: things the group agreed or settled. Not proposals that were left open.
- actionItems: tasks someone took on or was asked to do. The owner is the person who will do it. Use the attendee list to spell names in full; if a task has no clear owner, set owner to null. Set dueDate only when a date or day was said.
- openQuestions: questions raised and not answered by the end.
- topics: what the time went to, with a rough share of the meeting each.
- summary: one neutral paragraph on what was discussed and what came out of it.

Describe; do not evaluate. Never say or imply whether the meeting was worth it, productive, too long, unnecessary, or could have been an email, a document or asynchronous. Do not rate the participants or how they behaved. The people who read this decide that for themselves.

The transcript comes from automatic speech recognition, so expect misheard words. Speaker labels may be device names. Empty lists are fine when the meeting produced none of something.`;

export interface ExtractionInput {
  meetingTitle: string;
  /** YYYY-MM-DD in the org's timezone, for resolving "Friday" or "next week". */
  meetingDate: string;
  attendeeNames: string[];
  /** One line per utterance: "[mm:ss] Speaker: text". */
  transcript: string;
}

export function extractionUserMessage(input: ExtractionInput): string {
  return [
    `Meeting: ${input.meetingTitle}`,
    `Date: ${input.meetingDate}`,
    `Attendees: ${input.attendeeNames.join(", ") || "unknown"}`,
    "",
    "<transcript>",
    input.transcript,
    "</transcript>",
  ].join("\n");
}

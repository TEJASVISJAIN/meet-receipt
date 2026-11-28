import { describe, expect, it } from "vitest";
import { realAdapters } from "@/adapters/real";
import { validateExtraction } from "@/lib/extraction-schema";

/**
 * Runs the real schema against the real API once. Costs a few cents, so it only runs when asked:
 *   RUN_LLM_CONTRACT=1 ANTHROPIC_API_KEY=sk-ant-... pnpm test tests/extraction.contract.test.ts
 */
const enabled = process.env.RUN_LLM_CONTRACT === "1";

const TRANSCRIPT = [
  "[00:04] Asha Rao: Okay, pricing page. Design is done, copy is the blocker.",
  "[00:15] Rohan's iPhone: I can own the copy changes. I'll have them by Wednesday.",
  "[00:31] Chen Li: Good. Then we ship the pricing page Friday, not next week. Everyone agree?",
  "[00:38] Asha Rao: Agreed.",
  "[00:40] Ben Okafor: Agreed. One thing nobody has answered: do annual plans get the launch discount too?",
  "[00:52] Chen Li: Let's park that, I need to check with finance.",
  "[01:05] Ben Okafor: Separately, hiring. We have two backend candidates in final rounds next week.",
  "[01:30] Chen Li: Ben, can you send me both packets before Monday?",
  "[01:34] Ben Okafor: Will do.",
].join("\n");

describe.runIf(enabled)("extraction against the real API", () => {
  it(
    "returns schema-valid output with the decision, owners and the open question",
    async () => {
      const { output, model } = await realAdapters.llm.extract({
        meetingTitle: "Pricing launch check-in",
        meetingDate: "2026-11-23",
        attendeeNames: ["Asha Rao", "Ben Okafor", "Chen Li", "Rohan Iyer"],
        transcript: TRANSCRIPT,
      });
      const parsed = validateExtraction.parse(output);
      console.info(model, JSON.stringify(parsed, null, 2));

      expect(model).toMatch(/^claude-/);
      expect(parsed.decisions.some((decision) => /friday/i.test(decision.text))).toBe(true);
      const copy = parsed.actionItems.find((item) => /copy/i.test(item.text));
      expect(copy?.owner).toMatch(/Rohan/);
      expect(copy?.dueDate).toBe("2026-11-25");
      expect(parsed.actionItems.some((item) => /Ben/.test(item.owner ?? "") && /packet|candidate/i.test(item.text))).toBe(true);
      expect(parsed.openQuestions.some((question) => /annual|discount/i.test(question.text))).toBe(true);
      expect(JSON.stringify(parsed)).not.toMatch(/worth (it|the time)|could have been|async/i);
    },
    180_000,
  );
});

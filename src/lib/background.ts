import { after } from "next/server";

const pending = new Set<Promise<unknown>>();

/**
 * Runs work after the response is sent, so slow follow-ups (the model call) don't hold up a webhook.
 * Outside a Next.js request (tests, scripts) `after` is unavailable; the work then starts right away
 * and `settleBackgroundWork` waits for it.
 */
export function runAfterResponse(task: () => Promise<unknown>) {
  try {
    after(task);
  } catch {
    const running = task().catch(() => undefined);
    pending.add(running);
    void running.finally(() => pending.delete(running));
  }
}

export async function settleBackgroundWork() {
  while (pending.size > 0) await Promise.all([...pending]);
}

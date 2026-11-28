/**
 * Checks domain-wide delegation end to end: impersonates one Workspace user through the
 * service account and prints their next five events. Usage: pnpm verify:calendar you@acme.com
 */
import { realAdapters } from "../src/adapters/real";

async function main() {
  const email = process.argv[2];
  if (!email) throw new Error("Usage: pnpm verify:calendar you@yourdomain.com");
  const now = new Date();
  const events = await realAdapters.calendar.listEvents(email, {
    timeMin: now.toISOString(),
    timeMax: new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString(),
  });
  const upcoming = events.filter((event) => event.status !== "cancelled").slice(0, 5);
  console.log(`✓ Delegation works for ${email}: ${events.length} events in the next 14 days.`);
  for (const event of upcoming) {
    const attendees = event.attendees?.length ?? 0;
    console.log(`  ${event.start.dateTime ?? event.start.date}  ${event.summary ?? "(no title)"}  (${attendees} invitees)`);
  }
}

main().catch((error) => {
  console.error(`✗ ${error instanceof Error ? error.message : error}`);
  console.error("  See SETUP.md step 4. A 'unauthorized_client' error usually means the client ID or scope in the Admin console does not match.");
  process.exit(1);
});

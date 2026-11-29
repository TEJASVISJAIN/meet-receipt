import { Suspense } from "react";
import { AppHeader, FormStatus } from "@/components/app-header";
import { requireFounderPage } from "@/lib/page-session";
import { getSettings } from "@/lib/settings";

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

export default function SettingsPage({ searchParams }: PageProps<"/settings">) {
  return (
    <main>
      <Suspense fallback={<p className="eyebrow">Meet Receipt</p>}>
        <SettingsForm searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function SettingsForm({ searchParams }: { searchParams: PageProps<"/settings">["searchParams"] }) {
  const founder = await requireFounderPage();
  const settings = await getSettings();
  const { saved, error } = await searchParams;

  return (
    <>
      <AppHeader founder={founder} current="/settings" />
      <h1>Settings</h1>
      <FormStatus saved={saved} error={error} />

      <form action="/api/settings" method="post" className="settings">
        <fieldset>
          <legend>Cost</legend>
          <label>
            Loaded-cost multiplier
            <input name="loadedMultiplier" type="number" step="0.05" min="1" max="5" defaultValue={settings.loadedMultiplier} required />
            <small>1.0 prices time at the band rate. Raise it to include benefits, payroll tax and overhead.</small>
          </label>
          <label>
            Alert threshold (USD per meeting)
            <input name="alertThreshold" type="number" step="50" min="0" defaultValue={settings.alertThreshold} required />
          </label>
        </fieldset>

        <fieldset>
          <legend>Monday digest</legend>
          <div className="row">
            <label>
              Day
              <select name="digestDay" defaultValue={settings.digestDay}>
                {DAYS.map((day) => <option key={day} value={day}>{day[0].toUpperCase() + day.slice(1)}</option>)}
              </select>
            </label>
            <label>
              Time
              <input name="digestTime" type="time" defaultValue={settings.digestTime} required />
            </label>
            <label>
              Timezone
              <input name="timezone" defaultValue={settings.timezone} placeholder="Asia/Kolkata" required />
            </label>
          </div>
          <label>
            Private Slack channel for the digest
            <input name="digestChannel" defaultValue={settings.digestChannel ?? ""} placeholder="C0123456789" />
            <small>
              Used when more than one founder is on the allowlist. Paste the channel ID from the channel&apos;s details, then invite the Meet Receipt app to the channel. With one founder, or no channel set, the digest goes to each founder as a DM.
            </small>
          </label>
        </fieldset>

        <fieldset>
          <legend>Recording bot</legend>
          <label>
            Bot name
            <input name="botName" defaultValue={settings.botName} required />
          </label>
          <label>
            Consent message posted in chat on join
            <textarea name="consentText" rows={3} defaultValue={settings.consentText} required />
          </label>
          <label>
            Internal people needed for a recording bot
            <input name="botMinInternal" type="number" min="2" max="50" defaultValue={settings.botMinInternal} required />
            <small>The bot only joins Google Meet calls with at least this many internal people and no outside guests. 3 by default; 2 is the lowest, since smaller meetings aren&apos;t priced.</small>
          </label>
          <label>
            Transcript retention (days, max 30)
            <input name="transcriptRetentionDays" type="number" min="1" max="30" defaultValue={settings.transcriptRetentionDays} required />
          </label>
        </fieldset>

        <fieldset>
          <legend>Access</legend>
          <label>
            Founder allowlist
            <textarea name="founderAllowlist" rows={2} defaultValue={settings.founderAllowlist.join(", ")} required />
            <small>Comma-separated Google emails. Only these people can sign in and see per-person costs.</small>
          </label>
        </fieldset>

        <button className="button">Save settings</button>
      </form>
    </>
  );
}

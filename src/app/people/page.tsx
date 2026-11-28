import { Suspense } from "react";
import { AppHeader, FormStatus } from "@/components/app-header";
import { requireFounderPage } from "@/lib/page-session";
import { isWorkspaceEmail, listRateBands, listRoster } from "@/lib/roster";
import { medianRate } from "@/lib/rates";
import { getSettings } from "@/lib/settings";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

export default function PeoplePage({ searchParams }: PageProps<"/people">) {
  return (
    <main className="wide">
      <Suspense fallback={<p className="eyebrow">Meet Receipt</p>}>
        <People searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function People({ searchParams }: { searchParams: PageProps<"/people">["searchParams"] }) {
  const founder = await requireFounderPage();
  const [bands, roster, settings, { saved, error }] = await Promise.all([listRateBands(), listRoster(), getSettings(), searchParams]);
  const median = medianRate(bands.map((band) => band.hourlyRate));
  const unassigned = roster.filter((entry) => entry.active && entry.isInternal && entry.estimated).length;
  const notInSlack = roster.filter((entry) => entry.active && entry.isInternal && !entry.slackLinked).length;
  // Before Slack is connected nobody is linked; only flag gaps once matching has started.
  const slackConnected = roster.some((entry) => entry.slackLinked);

  return (
    <>
      <AppHeader founder={founder} current="/people" />
      <h1>People &amp; rates</h1>
      <p className="muted">
        Meetings are priced from hourly rate bands, never salaries. Rates shown include the loaded multiplier ({settings.loadedMultiplier}×).
      </p>
      <FormStatus saved={saved} error={error} />

      <section className="card">
        <h2>Rate bands</h2>
        {bands.length === 0 && <p className="muted">No bands yet. Add one below, e.g. &ldquo;Engineer, $90&rdquo;.</p>}
        {bands.length > 0 && (
          <table>
            <thead>
              <tr><th>Band</th><th>Hourly rate (USD)</th><th className="num">People</th><th /></tr>
            </thead>
            <tbody>
              {bands.map((band) => (
                <tr key={band.id}>
                  <td><input form={`band-${band.id}`} name="name" defaultValue={band.name} required aria-label="Band name" /></td>
                  <td><input form={`band-${band.id}`} name="hourlyRate" type="number" min="1" step="1" defaultValue={band.hourlyRate} required aria-label="Hourly rate" /></td>
                  <td className="num">{roster.filter((entry) => entry.rateBandId === band.id).length}</td>
                  <td className="actions">
                    <form id={`band-${band.id}`} action={`/api/rate-bands/${band.id}`} method="post">
                      <button name="intent" value="update" className="link">Save</button>{" "}
                      <button name="intent" value="delete" formNoValidate className="link danger">Delete</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <form action="/api/rate-bands" method="post" className="inline-add">
          <input name="name" placeholder="Band name" required aria-label="New band name" />
          <input name="hourlyRate" type="number" min="1" step="1" placeholder="Hourly rate" required aria-label="New band hourly rate" />
          <button className="button">Add band</button>
        </form>
        {bands.length > 0 && (
          <p className="muted small">People without a band are priced at the median, {usd.format(median)}/hr before the multiplier, and flagged as estimated. Deleting a band moves its people there.</p>
        )}
      </section>

      <section className="card">
        <h2>People</h2>
        {unassigned > 0 && <p className="notice">{unassigned} {unassigned === 1 ? "person needs" : "people need"} a band. Their costs are estimated until assigned.</p>}
        {slackConnected && notInSlack > 0 && (
          <p className="notice">{notInSlack} {notInSlack === 1 ? "person isn't" : "people aren't"} matched to a Slack account by email, so they won&rsquo;t get receipts or alerts.</p>
        )}
        {roster.length === 0 && <p className="muted">No one yet. Calendar import (coming next) adds everyone on your domain automatically. You can also add people here.</p>}
        {roster.length > 0 && (
          <div className="scroll">
            <table>
              <thead>
                <tr><th>Name</th><th>Email</th><th>Aliases</th><th>Band</th><th className="num">Rate</th><th>Internal</th><th>Active</th><th /></tr>
              </thead>
              <tbody>
                {roster.map((entry) => {
                  const formId = `person-${entry.id}`;
                  const domainPerson = isWorkspaceEmail(entry.email);
                  return (
                    <tr key={entry.id} className={entry.active ? undefined : "inactive"}>
                      <td><input form={formId} name="name" defaultValue={entry.name} required aria-label="Name" /></td>
                      <td className="mono">{entry.email}{slackConnected && entry.isInternal && !entry.slackLinked && <span className="tag" title="No Slack account with this email">not in Slack</span>}</td>
                      <td><input form={formId} name="aliases" defaultValue={entry.aliases.join(", ")} placeholder="e.g. Rohan's iPhone" aria-label="Aliases" /></td>
                      <td>
                        <select form={formId} name="rateBandId" defaultValue={entry.rateBandId ?? ""} aria-label="Band">
                          <option value="">Unassigned</option>
                          {bands.map((band) => <option key={band.id} value={band.id}>{band.name}</option>)}
                        </select>
                      </td>
                      <td className="num">
                        {usd.format(entry.hourlyRate)}/hr {entry.estimated && <span className="badge">estimated</span>}
                      </td>
                      <td>
                        <input form={formId} name="isInternal" type="checkbox" defaultChecked={entry.isInternal} disabled={domainPerson} aria-label="Internal" title={domainPerson ? "Everyone on your Workspace domain is internal" : "Count this contractor as internal"} />
                      </td>
                      <td><input form={formId} name="active" type="checkbox" defaultChecked={entry.active} aria-label="Active" /></td>
                      <td className="actions">
                        <form id={formId} action={`/api/people/${entry.id}`} method="post"><button className="link">Save</button></form>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <form action="/api/people" method="post" className="inline-add">
          <input name="name" placeholder="Name" required aria-label="New person name" />
          <input name="email" type="email" placeholder="Email" required aria-label="New person email" />
          <select name="rateBandId" defaultValue="" aria-label="New person band">
            <option value="">Unassigned</option>
            {bands.map((band) => <option key={band.id} value={band.id}>{band.name}</option>)}
          </select>
          <label className="check"><input name="isInternal" type="checkbox" /> Internal contractor</label>
          <button className="button">Add person</button>
        </form>
      </section>
    </>
  );
}

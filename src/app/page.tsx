import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { Bricolage_Grotesque, Courier_Prime } from "next/font/google";
import { Calculator } from "@/components/landing/calculator";
import { LiveMeter } from "@/components/landing/live-meter";
import { founderFromToken, SESSION_COOKIE } from "@/lib/session";
import styles from "./landing.module.css";

const display = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-display", axes: ["wdth", "opsz"] });
const receipt = Courier_Prime({ subsets: ["latin"], weight: ["400", "700"], variable: "--font-receipt" });

export const metadata: Metadata = {
  title: "Meet Receipt: what your meetings cost, and what came out of them",
  description:
    "Meet Receipt prices every internal meeting from your Google Calendar, records the ones worth recording, and sends everyone a receipt in Slack: the cost, the decisions, the action items.",
};

/** Founders who are signed in get a way straight back to their dashboard; everyone else gets sign-in. */
async function AccountLink() {
  const founder = await founderFromToken((await cookies()).get(SESSION_COOKIE)?.value).catch(() => null);
  return founder ? (
    <Link className={styles.navLink} href="/home">Open your dashboard</Link>
  ) : (
    <Link className={styles.navLink} href="/login">Founder sign-in</Link>
  );
}

const STEPS = [
  {
    title: "It reads your calendars, and only reads them.",
    body: "A Google service account looks at everyone's calendar with read-only access. Nobody installs anything, and nothing is ever written back: no invites, no edits.",
  },
  {
    title: "It prices every meeting with two or more colleagues.",
    body: "Minutes multiplied by the rate band each person sits in. Recurring meetings get a yearly run rate, and you can see when the weekly sync quietly grows from five people to nine.",
  },
  {
    title: "It sits in on the ones worth recording, in plain sight.",
    body: "Google Meet calls with three or more colleagues and no outside guests get a bot called “Meet Receipt (recording)”. It says what it's for in the chat, and anyone in the call can remove it.",
  },
  {
    title: "Everyone gets a receipt in Slack.",
    body: "What the meeting cost, scheduled against actual time, what was decided, who's doing what, and what's still open. Plus three buttons: worth it, partly, not worth it.",
  },
  {
    title: "Founders get Monday's digest.",
    body: "Last week's total, the most expensive meetings, the recurring series by yearly cost, and the meetings your team rated lowest.",
  },
];

const VISIBILITY: [string, boolean, boolean, boolean][] = [
  ["Total cost of the meeting", true, true, true],
  ["Scheduled against actual time", true, true, true],
  ["Decisions, action items, open questions", true, true, true],
  ["Poll results, once three people answer", true, true, true],
  ["Speaking share, by name", false, true, true],
  ["Late starts and early leavers, as counts", false, true, true],
  ["Each person's minutes and cost", false, false, true],
];

const NEVER = [
  ["Record video.", "It asks for a transcript and who was in the call. The recording service deletes everything as soon as Meet Receipt has fetched it."],
  ["Keep transcripts.", "They're gone after 30 days, sooner if you choose. Costs and decisions stay."],
  ["Tell you whether a meeting was worth it.", "It reports what happened. The people who were there answer the poll."],
  ["Know who voted what.", "Votes are stored with no name, time or order attached. Not hidden: never recorded."],
  ["Touch anyone's calendar.", "Read-only access, and no invite to add. Your team books meetings the way they already do."],
  ["Show colleagues what each other cost.", "Per-person numbers are for founders only. The receipt is not a scoreboard."],
];

export default function LandingPage() {
  return (
    <div className={`${display.variable} ${receipt.variable} ${styles.page}`}>
      <header className={styles.nav}>
        <span className={styles.wordmark}>Meet Receipt</span>
        <Suspense fallback={<Link className={styles.navLink} href="/login">Founder sign-in</Link>}>
          <AccountLink />
        </Suspense>
      </header>

      <main className={styles.main}>
        <section className={styles.hero}>
          <div className={styles.heroText}>
            <h1>Your meetings cost money. Now they come with a receipt.</h1>
            <p className={styles.lede}>
              Meet Receipt prices every internal meeting from your Google Calendar, quietly records the ones worth recording, and sends everyone who was there a receipt in Slack: what it cost, what was decided, and who&apos;s doing what.
            </p>
            <div className={styles.actions}>
              <Link className={styles.primary} href="/login">Sign in with Google</Link>
              <a className={styles.secondary} href="#how">See how it works</a>
            </div>
            <p className={styles.fine}>For founders of 15 to 75 person teams on Google Workspace, Google Meet and Slack. Only people on your founder list can sign in.</p>
          </div>

          <figure className={styles.printer}>
            <div className={styles.slot} aria-hidden="true" />
            <div className={styles.feed}>
              <div className={`${styles.paper} ${styles.sample}`}>
                <p className={styles.paperHead}>Thursday planning review</p>
                <p className={styles.center}>Thu 9:00 to 10:30, 7 people</p>
                <hr className={styles.rule} />
                <p className={`${styles.line} ${styles.total}`}><span>TOTAL</span><span>$1,214</span></p>
                <p className={styles.line}><span>scheduled</span><span>90 min</span></p>
                <p className={styles.line}><span>actual</span><span>104 min</span></p>
                <hr className={styles.rule} />
                <p className={styles.section}>Decided</p>
                <p>Ship the pricing page on Thursday.</p>
                <p className={styles.section}>Doing</p>
                <p>Checkout changes: Arjun</p>
                <p>Release notes: Kavya, by Wed</p>
                <p className={styles.section}>Still open</p>
                <p>Do existing customers keep their price?</p>
                <hr className={styles.rule} />
                <p className={styles.center}>Was this worth your time?</p>
                <p className={styles.buttons}><span>Worth it</span><span>Partly</span><span>Not worth it</span></p>
                <p className={`${styles.center} ${styles.small}`}>Anonymous. Results show once three people answer.</p>
              </div>
            </div>
            <figcaption>What everyone who was in the meeting gets in Slack. No one sees what a colleague cost.</figcaption>
          </figure>
        </section>

        <LiveMeter />

        <Calculator />

        <section id="how" className={styles.how} aria-labelledby="how-heading">
          <h2 id="how-heading">How it works</h2>
          <ol className={styles.steps}>
            {STEPS.map((step) => (
              <li key={step.title}>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className={styles.visibility} aria-labelledby="visibility-heading">
          <div className={styles.visibilityText}>
            <h2 id="visibility-heading">Who sees what</h2>
            <p>Each receipt shows only what that person&apos;s role allows. The organizer sees enough to fix a meeting; founders see enough to fix the calendar.</p>
          </div>
          <div className={`${styles.paper} ${styles.ledger}`}>
            <table>
              <colgroup><col className={styles.what} /><col /><col /><col /></colgroup>
              <thead>
                <tr><th scope="col"><span className={styles.srOnly}>What</span></th><th scope="col">Attendees</th><th scope="col">Organizer</th><th scope="col">Founders</th></tr>
              </thead>
              <tbody>
                {VISIBILITY.map(([what, ...who]) => (
                  <tr key={what}>
                    <th scope="row">{what}</th>
                    {who.map((sees, index) => (
                      <td key={index}>{sees ? <span aria-label="yes">✓</span> : <span aria-label="no" className={styles.no}>·</span>}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className={styles.never} aria-labelledby="never-heading">
          <h2 id="never-heading">What it will never do</h2>
          <dl>
            {NEVER.map(([what, why]) => (
              <div key={what}>
                <dt>{what}</dt>
                <dd>{why}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className={styles.closing}>
          <h2>Find out what last quarter cost.</h2>
          <p>On first sign-in, Meet Receipt prices the last 90 days of every calendar, so your first Monday digest already has real numbers in it.</p>
          <Link className={styles.primary} href="/login">Sign in with Google</Link>
        </section>
      </main>

      <footer className={styles.footer}>
        <p>Meet Receipt. Reads calendars, never writes them. Thank you for your business.</p>
      </footer>
    </div>
  );
}

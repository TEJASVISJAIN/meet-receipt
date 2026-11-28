/** Re-prices a meeting or a whole series at today's rates. Rewrites history for that scope only, so it asks first. */
export function RecomputeForm({ action, scope }: { action: string; scope: "meeting" | "series" }) {
  const what = scope === "meeting" ? "this meeting" : "every meeting in this series";
  return (
    <section className="card">
      <h2>Correct the rates</h2>
      <p className="muted small">
        Costs keep the rates in force when each meeting happened, so changing a band never rewrites the past on its own. If a rate was simply wrong, recompute {what} at
        today&apos;s bands and multiplier. Other meetings are untouched.
      </p>
      <form action={action} method="post" className="inline">
        <label className="check">
          <input type="checkbox" name="confirm" value="yes" required /> I understand this rewrites the cost of {what}
        </label>{" "}
        <button className="button small">Recompute</button>
      </form>
    </section>
  );
}

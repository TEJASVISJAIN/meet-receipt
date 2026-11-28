import Link from "next/link";

export default function NotFound() {
  return (
    <main className="narrow">
      <p className="eyebrow">Meet Receipt</p>
      <h1>Not found</h1>
      <p className="muted">That meeting or series doesn&rsquo;t exist, or it was removed from the calendar.</p>
      <Link className="button" href="/meetings">Back to meetings</Link>
    </main>
  );
}

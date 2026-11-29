import Link from "next/link";

const LINKS = [
  { href: "/home", label: "Home" },
  { href: "/meetings", label: "Meetings" },
  { href: "/series", label: "Recurring" },
  { href: "/people", label: "People & rates" },
  { href: "/settings", label: "Settings" },
];

/** The counter-green bar across the top of every founder page, matching the public landing page. */
export function AppHeader({ founder, current }: { founder: string; current: string }) {
  return (
    <header className="appbar">
      <div className="appbar-inner">
        <Link href="/home" className="wordmark">Meet Receipt</Link>
        <nav className="nav" aria-label="Main">
          {LINKS.map((link) => (
            <Link key={link.href} href={link.href} aria-current={link.href === current ? "page" : undefined}>
              {link.label}
            </Link>
          ))}
        </nav>
        <form action="/api/auth/logout" method="post" className="account">
          <span>{founder}</span> <button className="link">Sign out</button>
        </form>
      </div>
    </header>
  );
}

export function FormStatus({ saved, error }: { saved?: string | string[]; error?: string | string[] }) {
  if (typeof error === "string") return <p className="notice error" role="alert">{error}</p>;
  if (saved) return <p className="notice" role="status">Saved.</p>;
  return null;
}

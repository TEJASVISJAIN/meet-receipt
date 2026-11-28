import { Suspense } from "react";

const ERRORS: Record<string, string> = {
  not_allowed: "That Google account is not on the founder allowlist.",
  invalid_request: "Sign-in expired or was tampered with. Try again.",
  not_configured: "Google sign-in is not configured yet. See SETUP.md, step 2.",
};

async function LoginError({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const { error } = await searchParams;
  const message = typeof error === "string" ? ERRORS[error] : undefined;
  return message ? <p className="notice error" role="alert">{message}</p> : null;
}

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="narrow">
      <p className="eyebrow">Meet Receipt</p>
      <h1>Founder sign-in</h1>
      <p className="muted">Only founders on the allowlist can sign in. Everyone else gets receipts in Slack.</p>
      <Suspense>
        <LoginError searchParams={searchParams} />
      </Suspense>
      <a className="button" href="/api/auth/login">Sign in with Google</a>
    </main>
  );
}

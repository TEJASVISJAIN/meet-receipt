import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { founderFromToken, SESSION_COOKIE } from "./session";

/** Page guard: the founder's email, or a redirect to the login page. */
export async function requireFounderPage(): Promise<string> {
  const email = await founderFromToken((await cookies()).get(SESSION_COOKIE)?.value);
  if (!email) redirect("/login");
  return email;
}

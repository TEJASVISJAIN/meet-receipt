import { NextRequest } from "next/server";
import { fakes } from "@/adapters/fakes";
import * as login from "@/app/api/auth/login/route";
import * as callback from "@/app/api/auth/callback/route";

const BASE = "http://localhost:3000";

type Handler = (request: NextRequest) => Promise<Response> | Response;

export function request(path: string, init: { method?: string; cookie?: string; bearer?: string; body?: unknown; form?: Record<string, string> } = {}) {
  const headers = new Headers();
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.bearer) headers.set("authorization", `Bearer ${init.bearer}`);
  let body: BodyInit | undefined;
  if (init.form) {
    body = new URLSearchParams(init.form);
    headers.set("content-type", "application/x-www-form-urlencoded");
  } else if (init.body !== undefined) {
    body = JSON.stringify(init.body);
    headers.set("content-type", "application/json");
  }
  return new NextRequest(new URL(path, BASE), { method: init.method ?? "GET", headers, body });
}

export function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
}

/** Signs in through the real login and callback routes with the fake Google sign-in returning `email`. */
export async function signIn(email: string): Promise<{ response: Response; cookie: string }> {
  const started = await login.GET(request("/api/auth/login"));
  const state = new URL(started.headers.get("location")!).searchParams.get("state")!;
  fakes.googleSignIn.nextEmail = email;
  const response = await (callback.GET as Handler)(
    request(`/api/auth/callback?code=fake-code&state=${state}`, { cookie: cookieHeader(started) }),
  );
  return { response, cookie: cookieHeader(response) };
}

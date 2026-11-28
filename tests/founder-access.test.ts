import { describe, expect, it, beforeEach } from "vitest";
import * as settings from "@/app/api/settings/route";
import * as callback from "@/app/api/auth/callback/route";
import { fakes } from "@/adapters/fakes";
import { request, signIn } from "./http";
import { validSettings } from "./fixtures/settings";

beforeEach(() => {
  process.env.FOUNDER_EMAILS = "founder@acme.test";
});

describe("founder access", () => {
  it("lets an allowlisted founder sign in and read settings with the PRD defaults", async () => {
    const { response, cookie } = await signIn("founder@acme.test");
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location")!).pathname).toBe("/meetings");

    const read = await settings.GET(request("/api/settings", { cookie }));
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      loadedMultiplier: 1,
      alertThreshold: 1000,
      digestDay: "monday",
      digestTime: "08:00",
      transcriptRetentionDays: 30,
      founderAllowlist: ["founder@acme.test"],
    });
  });
});

describe("founder access refusals", () => {
  it("refuses a Google account that is not on the allowlist", async () => {
    const { response, cookie } = await signIn("someone@acme.test");
    expect(response.headers.get("location")).toContain("/login?error=not_allowed");

    const read = await settings.GET(request("/api/settings", { cookie }));
    expect(read.status).toBe(401);
  });

  it("refuses an account whose Google email is unverified", async () => {
    fakes.googleSignIn.nextEmailVerified = false;
    const { response } = await signIn("founder@acme.test");
    expect(response.headers.get("location")).toContain("/login?error=not_allowed");
  });

  it("refuses a callback whose state does not match the login cookie", async () => {
    const forged = await callback.GET(request("/api/auth/callback?code=x&state=forged", { cookie: "mr_oauth_state=real; mr_oauth_verifier=v" }));
    expect(forged.headers.get("location")).toContain("/login?error=invalid_request");
  });

  it("revokes access as soon as a founder is removed from the allowlist", async () => {
    process.env.FOUNDER_EMAILS = "founder@acme.test,cofounder@acme.test";
    const { cookie } = await signIn("cofounder@acme.test");
    const founder = await signIn("founder@acme.test");

    const update = await settings.PUT(
      request("/api/settings", { method: "PUT", cookie: founder.cookie, body: { ...validSettings, founderAllowlist: ["founder@acme.test"] } }),
    );
    expect(update.status).toBe(200);

    const read = await settings.GET(request("/api/settings", { cookie }));
    expect(read.status).toBe(401);
  });
});

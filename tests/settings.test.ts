import { beforeEach, describe, expect, it } from "vitest";
import * as settings from "@/app/api/settings/route";
import { request, signIn } from "./http";
import { validSettings } from "./fixtures/settings";

let cookie: string;

beforeEach(async () => {
  process.env.FOUNDER_EMAILS = "founder@acme.test";
  ({ cookie } = await signIn("founder@acme.test"));
});

describe("org settings", () => {
  it("persists saved settings and returns them on the next read", async () => {
    await settings.PUT(request("/api/settings", { method: "PUT", cookie, body: validSettings }));
    const read = await settings.GET(request("/api/settings", { cookie }));
    expect(await read.json()).toMatchObject(validSettings);
  });

  it("saves from the settings page form and redirects back with a confirmation", async () => {
    const response = await settings.POST(
      request("/api/settings", {
        method: "POST",
        cookie,
        form: { ...validSettings, loadedMultiplier: "1.25", alertThreshold: "1500", transcriptRetentionDays: "14", founderAllowlist: "founder@acme.test, cfo@acme.test" },
      }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/settings?saved=1");

    const read = await (await settings.GET(request("/api/settings", { cookie }))).json();
    expect(read).toMatchObject({ loadedMultiplier: 1.25, alertThreshold: 1500, transcriptRetentionDays: 14, founderAllowlist: ["founder@acme.test", "cfo@acme.test"] });
  });

  it.each([
    ["an empty founder allowlist", { founderAllowlist: [] }],
    ["retention longer than the 30 days the PRD allows", { transcriptRetentionDays: 90 }],
    ["a multiplier below 1", { loadedMultiplier: 0.5 }],
    ["an unknown timezone", { timezone: "Mars/Olympus" }],
    ["a malformed digest time", { digestTime: "8am" }],
  ])("rejects %s and leaves settings unchanged", async (_label, override) => {
    const response = await settings.PUT(request("/api/settings", { method: "PUT", cookie, body: { ...validSettings, ...override } }));
    expect(response.status).toBe(400);
    const read = await (await settings.GET(request("/api/settings", { cookie }))).json();
    expect(read.alertThreshold).toBe(1000);
  });

  it("refuses writes without a founder session", async () => {
    const response = await settings.PUT(request("/api/settings", { method: "PUT", body: validSettings }));
    expect(response.status).toBe(401);
  });
});

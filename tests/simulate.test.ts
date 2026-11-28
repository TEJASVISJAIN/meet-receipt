import { afterEach, describe, expect, it } from "vitest";
import * as simulate from "@/app/api/dev/simulate/route";
import { request } from "./http";

const originalNodeEnv = process.env.NODE_ENV;

afterEach(() => {
  (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
  delete process.env.VERCEL_ENV;
});

describe("dev simulate route", () => {
  it("replays a fixture through the app's own routes and reports each step", async () => {
    const response = await simulate.POST(request("/api/dev/simulate", { method: "POST", body: { fixture: "smoke" } }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      fixture: "smoke",
      steps: [{ method: "GET", path: "/api/health", status: 200, body: { ok: true, database: "ok" } }],
    });
  });

  it("returns 404 for a fixture that does not exist", async () => {
    const response = await simulate.POST(request("/api/dev/simulate", { method: "POST", body: { fixture: "../../package" } }));
    expect(response.status).toBe(404);
  });

  it.each([
    ["NODE_ENV", "production"],
    ["VERCEL_ENV", "production"],
  ])("is unreachable when %s is %s", async (name, value) => {
    (process.env as Record<string, string | undefined>)[name] = value;
    const response = await simulate.POST(request("/api/dev/simulate", { method: "POST", body: { fixture: "smoke" } }));
    expect(response.status).toBe(404);
  });
});

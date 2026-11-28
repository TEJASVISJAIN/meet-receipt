import { beforeEach, describe, expect, it } from "vitest";
import * as rateBands from "@/app/api/rate-bands/route";
import * as rateBand from "@/app/api/rate-bands/[id]/route";
import * as people from "@/app/api/people/route";
import * as person from "@/app/api/people/[id]/route";
import * as settings from "@/app/api/settings/route";
import { request, signIn } from "./http";
import { validSettings } from "./fixtures/settings";

let cookie: string;

beforeEach(async () => {
  process.env.FOUNDER_EMAILS = "founder@acme.test";
  process.env.GOOGLE_WORKSPACE_DOMAIN = "acme.test";
  ({ cookie } = await signIn("founder@acme.test"));
});

const params = (id: string | number) => ({ params: Promise.resolve({ id: String(id) }) });

async function createBand(name: string, hourlyRate: string) {
  const response = await rateBands.POST(request("/api/rate-bands", { method: "POST", cookie, form: { name, hourlyRate } }));
  expect(response.status).toBe(303);
}

async function bandsByName(): Promise<Record<string, { id: number; hourlyRate: number }>> {
  const list = await (await rateBands.GET(request("/api/rate-bands", { cookie }))).json();
  return Object.fromEntries(list.map((band: { name: string; id: number; hourlyRate: number }) => [band.name, band]));
}

async function addPerson(form: Record<string, string>) {
  const response = await people.POST(request("/api/people", { method: "POST", cookie, form }));
  expect(response.status).toBe(303);
  return response;
}

async function roster(): Promise<Record<string, Record<string, unknown>>> {
  const list = await (await people.GET(request("/api/people", { cookie }))).json();
  return Object.fromEntries(list.map((row: { email: string }) => [row.email, row]));
}

async function setMultiplier(loadedMultiplier: number) {
  await settings.PUT(request("/api/settings", { method: "PUT", cookie, body: { ...validSettings, loadedMultiplier } }));
}

describe("rate for a person", () => {
  beforeEach(async () => {
    await createBand("Engineer", "100");
    await createBand("Senior", "150");
    await createBand("Executive", "250");
  });

  it("prices an assigned person at their band rate times the loaded multiplier", async () => {
    await setMultiplier(1.2);
    const { Engineer } = await bandsByName();
    await addPerson({ email: "asha@acme.test", name: "Asha Rao", rateBandId: String(Engineer.id) });

    expect((await roster())["asha@acme.test"]).toMatchObject({ band: "Engineer", hourlyRate: 120, estimated: false });
  });

  it("prices an unassigned person at the median band rate and flags it estimated", async () => {
    await setMultiplier(1.2);
    await addPerson({ email: "new.hire@acme.test", name: "New Hire" });

    expect((await roster())["new.hire@acme.test"]).toMatchObject({ band: null, hourlyRate: 180, estimated: true });
  });

  it("uses the mean of the two middle bands when there is an even number of bands", async () => {
    const { Executive } = await bandsByName();
    await rateBand.POST(request(`/api/rate-bands/${Executive.id}`, { method: "POST", cookie, form: { intent: "delete" } }), params(Executive.id));
    await addPerson({ email: "new.hire@acme.test", name: "New Hire" });

    expect((await roster())["new.hire@acme.test"]).toMatchObject({ hourlyRate: 125, estimated: true });
  });

  it("re-prices people when their band's rate is edited", async () => {
    const { Senior } = await bandsByName();
    await addPerson({ email: "dev@acme.test", name: "Dev Patel", rateBandId: String(Senior.id) });
    await rateBand.POST(request(`/api/rate-bands/${Senior.id}`, { method: "POST", cookie, form: { intent: "update", name: "Senior", hourlyRate: "175" } }), params(Senior.id));

    expect((await roster())["dev@acme.test"]).toMatchObject({ hourlyRate: 175, estimated: false });
  });

  it("moves people to the estimated median when their band is deleted", async () => {
    const { Executive } = await bandsByName();
    await addPerson({ email: "ceo@acme.test", name: "C. E. O.", rateBandId: String(Executive.id) });
    await rateBand.POST(request(`/api/rate-bands/${Executive.id}`, { method: "POST", cookie, form: { intent: "delete" } }), params(Executive.id));

    expect((await roster())["ceo@acme.test"]).toMatchObject({ band: null, hourlyRate: 125, estimated: true });
  });
});

describe("roster membership", () => {
  it("treats a Workspace-domain email as internal without being told", async () => {
    await addPerson({ email: "Asha@ACME.test", name: "Asha Rao" });
    expect((await roster())["asha@acme.test"]).toMatchObject({ isInternal: true, active: true });
  });

  it("lets the founder add a contractor on another domain as internal", async () => {
    await addPerson({ email: "sam@freelance.test", name: "Sam Contractor", isInternal: "on" });
    expect((await roster())["sam@freelance.test"]).toMatchObject({ isInternal: true });
  });

  it("keeps a non-domain person external unless marked internal", async () => {
    await addPerson({ email: "advisor@other.test", name: "An Advisor" });
    expect((await roster())["advisor@other.test"]).toMatchObject({ isInternal: false });
  });

  it("marks a person inactive and keeps domain people internal on edit", async () => {
    await addPerson({ email: "leaver@acme.test", name: "Leaver", aliases: "Lee, L." });
    const { id } = (await roster())["leaver@acme.test"] as { id: number };
    const response = await person.POST(request(`/api/people/${id}`, { method: "POST", cookie, form: { name: "Leaver", aliases: "Lee, L." } }), params(id));
    expect(response.status).toBe(303);

    expect((await roster())["leaver@acme.test"]).toMatchObject({ active: false, isInternal: true, aliases: ["Lee", "L."] });
  });

  it("refuses a duplicate email with a readable error", async () => {
    await addPerson({ email: "asha@acme.test", name: "Asha Rao" });
    const response = await addPerson({ email: "asha@acme.test", name: "Asha Again" });
    expect(new URL(response.headers.get("location")!).searchParams.get("error")).toContain("already on the roster");
  });

  it.each([
    ["a negative rate", { name: "Intern", hourlyRate: "-5" }],
    ["a blank name", { name: " ", hourlyRate: "40" }],
  ])("rejects a band with %s", async (_label, form) => {
    const response = await rateBands.POST(request("/api/rate-bands", { method: "POST", cookie, form }));
    expect(response.headers.get("location")).toContain("error=");
    expect(await bandsByName()).toEqual({});
  });

  it("refuses every roster route without a founder session", async () => {
    expect((await people.GET(request("/api/people"))).status).toBe(401);
    expect((await rateBands.POST(request("/api/rate-bands", { method: "POST", form: { name: "X", hourlyRate: "1" } }))).status).toBe(401);
  });

  it("never stores or returns a salary, even when one is posted", async () => {
    await addPerson({ email: "asha@acme.test", name: "Asha Rao", salary: "180000" });
    expect(Object.keys((await roster())["asha@acme.test"])).not.toContain("salary");
  });
});

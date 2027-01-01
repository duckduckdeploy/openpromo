import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dataDb, schema } from "../src/db";
import { withOffer } from "../src/services/creations";
import { dayBriefs } from "../src/services/dates";
import { postingDays, runPlan } from "../src/services/plan";
import { BRAND, brandedProject } from "./branded";
import { harness } from "./harness";

const OFFER = { weekday: 2, text: "2 croissants for $5", until: "2027-02-16" };
/** What the writer was asked, newest last. */
const prompts = () => harness.fake.requests.map((r) => JSON.stringify(r.body ?? "")).filter((b) => b.includes("post ideas for this business"));

describe("local dates and the weekly offer", () => {
  it("lists dates for the country and trade once a country is set", async () => {
    const { api, project } = await brandedProject();
    const url = `/projects/${project.id}/dates?from=2027-10-01&to=2027-10-31`;
    expect(await api.ok("GET", url)).toEqual({ country: null, weeklyOffer: null, occasions: [] });
    expect(await api.ok("PATCH", `/projects/${project.id}`, { country: "US", weeklyOffer: { weekday: 2, text: " 2 croissants for $5 " } })).toMatchObject({ country: "US", weeklyOffer: { weekday: 2, text: "2 croissants for $5", until: null } });
    expect((await api.ok("GET", url)).occasions.map((o: any) => o.name)).toEqual(["World Bread Day", "Halloween"]);
    // Leaving a field out keeps it; null clears it.
    expect(await api.ok("PATCH", `/projects/${project.id}`, { weeklyOffer: null })).toMatchObject({ country: "US", weeklyOffer: null });
    for (const bad of [{ country: "XX" }, { weeklyOffer: { weekday: 8, text: "Cake" } }, { weeklyOffer: { weekday: 1, text: "Cake", until: "soon" } }]) expect((await api.patch(`/projects/${project.id}`, bad)).status).toBe(400);
  });

  it("gives the offer its weekday, and an occasion the last free day before it", () => {
    expect(postingDays("2027-02-01", "2027-02-28", 3, OFFER)).toEqual(["2027-02-02", "2027-02-03", "2027-02-05", "2027-02-09", "2027-02-10", "2027-02-12", "2027-02-16", "2027-02-17", "2027-02-19", "2027-02-22", "2027-02-24", "2027-02-26"]);
    expect(postingDays("2027-02-01", "2027-02-07", 2, OFFER)).toEqual(["2027-02-02", "2027-02-04"]);
    const project = { country: "US", weeklyOffer: OFFER, brand: BRAND } as unknown as Parameters<typeof dayBriefs>[0];
    const briefs = dayBriefs(project, ["2027-02-09", "2027-02-10", "2027-02-12", "2027-02-16"]);
    expect([...briefs.keys()].sort()).toEqual(["2027-02-09", "2027-02-12", "2027-02-16"]);
    expect(briefs.get("2027-02-09")).toContain("2 croissants for $5");
    expect(briefs.get("2027-02-12")).toContain("Valentine's Day is on Sunday 2027-02-14, so this post comes before it");
    // The only day near Valentine's is the offer's: it stays the offer's.
    expect(dayBriefs(project, ["2027-02-09"]).get("2027-02-09")).not.toContain("Valentine");
  });

  it("tells the writer what each day of the month is for", { timeout: 60_000 }, async () => {
    const { api, project } = await brandedProject();
    await api.ok("PATCH", `/projects/${project.id}`, { country: "US", weeklyOffer: OFFER });
    const { estimate } = await api.ok("GET", `/projects/${project.id}/plan?from=2027-02-08&to=2027-02-14&perWeek=3`);
    expect(estimate.days).toEqual(["2027-02-09", "2027-02-10", "2027-02-12"]);
    await api.ok("POST", `/projects/${project.id}/plan`, { from: "2027-02-08", to: "2027-02-14", perWeek: 3, types: ["image"], maxUsd: 0.06 });
    await runPlan((harness.enqueued.filter((j) => j.name === "plan.run").at(-1)!.data as { planId: string }).planId);
    const asked = prompts().at(-1)!;
    expect(asked).toMatch(/1\. Tuesday 2027-02-09: This is the day of the weekly offer.*2\. Wednesday 2027-02-10\\+n3\. Friday 2027-02-12: Valentine's Day is on Sunday/);
  });

  it("writes one idea for an occasion, on its day", async () => {
    const { api, project } = await brandedProject();
    const ask = { count: 1, occasion: "mothers-day", plannedFor: "2027-05-07" };
    expect((await api.post(`/projects/${project.id}/ideas`, ask)).body.error?.message).toContain("country first");
    await api.ok("PATCH", `/projects/${project.id}`, { country: "US" });
    const calls = prompts().length;
    expect((await api.post(`/projects/${project.id}/ideas`, { ...ask, occasion: "nope" })).status).toBe(400);
    expect(prompts()).toHaveLength(calls);
    const [idea] = await api.ok("POST", `/projects/${project.id}/ideas`, ask);
    expect(idea.plannedFor).toBe("2027-05-07");
    expect(prompts().at(-1)).toContain("Mother's Day is on Sunday 2027-05-09");
  });

  it("lets a post state the offer's price, until its last day", async () => {
    const { api, project } = await brandedProject();
    const made = await api.ok("POST", `/projects/${project.id}/creations`, { type: "image", brief: "Bread" });
    const spec = structuredClone(made.spec);
    spec.scenes[0].text.headline = "2 croissants for $5";
    const unbacked = (c: any) => c.checks.filter((x: any) => x.message.includes("$5")).length;
    expect(unbacked(await api.ok("PUT", `/creations/${made.id}`, { spec }))).toBe(1);
    await api.ok("PATCH", `/projects/${project.id}`, { weeklyOffer: { weekday: 2, text: "2 croissants for $5" } });
    expect(unbacked(await api.ok("PUT", `/creations/${made.id}`, { spec }))).toBe(0);
    const [row] = await dataDb.select().from(schema.projects).where(eq(schema.projects.id, project.id));
    expect(row!.brand!.positioning.offers).toEqual([]);
    expect(withOffer({ ...row!, weeklyOffer: { ...OFFER, until: "2020-01-01" } }, BRAND).positioning.offers).toEqual([]);
  });
});

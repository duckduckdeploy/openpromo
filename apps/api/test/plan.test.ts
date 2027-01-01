import { creationSpec } from "@openpromo/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dataDb, schema } from "../src/db";
import { planPrice, postingDays, runPlan } from "../src/services/plan";
import { brandedProject } from "./branded";
import { readyUser } from "./client";
import { harness } from "./harness";

const WEEKS = { from: "2027-02-01", to: "2027-02-14" }; // Monday to Sunday, two weeks
const queued = () => (harness.enqueued.filter((j) => j.name === "plan.run").at(-1)!.data as { planId: string }).planId;

describe("make a month", () => {
  it("spreads posts over the week and prices them", () => {
    expect(postingDays("2027-02-01", "2027-02-07", 3)).toEqual(["2027-02-01", "2027-02-03", "2027-02-05"]);
    expect(postingDays("2027-02-01", "2027-02-28", 7)).toHaveLength(28);
    expect(planPrice(12)).toEqual({ usd: 0.76, maxUsd: 1.26 });
    expect(planPrice(0)).toEqual({ usd: 0, maxUsd: 0 });
  });

  it("writes an idea and a draft for every free day, and leaves days that have a post alone", { timeout: 60_000 }, async () => {
    const { api, project } = await brandedProject();
    const [own] = await dataDb.insert(schema.ideas).values({ projectId: project.id, type: "image", channel: "instagram", goal: "proof", title: "Mine", hook: "Hi", plannedFor: "2027-02-03" }).returning();
    const { estimate } = await api.ok("GET", `/projects/${project.id}/plan?from=${WEEKS.from}&to=${WEEKS.to}&perWeek=3`);
    expect(estimate.days).toEqual(["2027-02-01", "2027-02-05", "2027-02-08", "2027-02-10", "2027-02-12"]);

    const started = await api.ok("POST", `/projects/${project.id}/plan`, { ...WEEKS, perWeek: 3, types: ["image"], maxUsd: estimate.maxUsd });
    expect(started).toMatchObject({ status: "queued", total: 5, written: 0 });
    expect((await api.post(`/projects/${project.id}/plan`, { ...WEEKS, maxUsd: 1 })).status).toBe(409);
    await runPlan(queued());

    const { latest } = await api.ok("GET", `/projects/${project.id}/plan`);
    expect(latest).toMatchObject({ status: "done", total: 5, written: 5, error: null });
    expect(latest.spentUsd).toBeGreaterThan(0);
    expect(latest.spentUsd).toBeLessThanOrEqual(estimate.maxUsd);
    const calendar = await api.ok("GET", `/projects/${project.id}/calendar?from=${WEEKS.from}&to=${WEEKS.to}`);
    expect(calendar.map((e: any) => [e.plannedFor, e.kind, e.type])).toEqual([
      ["2027-02-01", "creation", "image"],
      ["2027-02-03", "idea", "image"],
      ["2027-02-05", "creation", "image"],
      ["2027-02-08", "creation", "image"],
      ["2027-02-10", "creation", "image"],
      ["2027-02-12", "creation", "image"],
    ]);
    expect(calendar[1].id).toBe(own!.id);
    expect((await api.post(`/projects/${project.id}/plan`, { ...WEEKS, perWeek: 3, maxUsd: 1 })).status).toBe(400);
  });

  it("starts nothing that could go over the approved price, and keeps the ideas", { timeout: 60_000 }, async () => {
    const { api, project } = await brandedProject();
    await api.ok("POST", `/projects/${project.id}/plan`, { ...WEEKS, perWeek: 1, maxUsd: 0.1 });
    await runPlan(queued());
    const { latest } = await api.ok("GET", `/projects/${project.id}/plan`);
    expect(latest).toMatchObject({ status: "done", total: 2, written: 0, error: expect.stringContaining("price you approved") });
    expect(latest.spentUsd).toBeLessThanOrEqual(0.1);
    expect(await api.ok("GET", `/projects/${project.id}/calendar?from=${WEEKS.from}&to=${WEEKS.to}`)).toMatchObject([{ kind: "idea" }, { kind: "idea" }]);
  });

  it("can be stopped, goes on after a restart, and runs once when it is queued twice", { timeout: 60_000 }, async () => {
    const { api, project } = await brandedProject();
    await api.ok("POST", `/projects/${project.id}/plan`, { ...WEEKS, perWeek: 1, maxUsd: 1 });
    const id = queued();
    expect(await api.ok("POST", `/plans/${id}/stop`)).toMatchObject({ status: "stopped" });
    await runPlan(id);
    expect((await api.ok("GET", `/projects/${project.id}/plan`)).latest).toMatchObject({ status: "stopped", written: 0, spentUsd: 0 });

    // As after a restart that came when the ideas were saved but nothing was written.
    const [again] = await dataDb.insert(schema.contentPlans).values({ projectId: project.id, days: ["2027-02-02"], maxUsd: 1 }).returning();
    await dataDb.insert(schema.ideas).values({ projectId: project.id, planId: again!.id, plannedFor: "2027-02-02", type: "image", channel: "instagram", goal: "proof", title: "Kept", hook: "Hi" });
    await Promise.all([runPlan(again!.id), runPlan(again!.id)]);
    expect((await api.ok("GET", `/projects/${project.id}/plan`)).latest).toMatchObject({ id: again!.id, status: "done", written: 1 });
    expect(await dataDb.select().from(schema.ideas).where(eq(schema.ideas.planId, again!.id))).toHaveLength(1);
    expect((await (await readyUser()).api.post(`/plans/${id}/stop`)).status).toBe(404);

    // Money set aside for a call that a restart cut off still counts.
    const [cut] = await dataDb.insert(schema.contentPlans).values({ projectId: project.id, days: ["2027-02-09"], maxUsd: 0.2, reservedUsd: 0.15 }).returning();
    const calls = harness.fake.requests.length;
    await runPlan(cut!.id);
    expect((await api.ok("GET", `/projects/${project.id}/plan`)).latest).toMatchObject({ id: cut!.id, written: 0, spentUsd: 0, error: expect.stringContaining("price you approved") });
    expect(harness.fake.requests).toHaveLength(calls);
  });
});

describe("render a month", () => {
  it("shows the price first, renders what has no current render, and names the rest", async () => {
    const { api, project } = await brandedProject();
    const add = (title: string, over: object = {}) => {
      const spec = creationSpec.parse({ scenes: [{ id: "s1", layout: "hero", text: { headline: title }, background: { generate: { kind: "image", prompt: "Oven", model: null } } }] });
      return dataDb.insert(schema.creations).values({ projectId: project.id, type: "image", title, format: "square", spec, status: "ready", plannedFor: "2027-02-02", ...over }).returning().then((r) => r[0]!);
    };
    const loaf = await add("Loaf");
    await add("Broken", { checks: [{ id: "x", level: "error", message: "Too long" }] });
    await add("Later", { plannedFor: "2027-03-02" });
    const quote = await api.ok("GET", `/projects/${project.id}/renders/estimate?from=${WEEKS.from}&to=${WEEKS.to}`);
    expect(quote).toMatchObject({ posts: [{ title: "Loaf" }], leftOut: [{ title: "Broken", reason: "Too long" }] });
    expect(quote.usd).toBeGreaterThan(0);

    expect((await api.post(`/projects/${project.id}/renders`, { ...WEEKS, maxUsd: quote.usd - 0.01 })).status).toBe(409);
    expect(await dataDb.select().from(schema.renders).where(eq(schema.renders.projectId, project.id))).toHaveLength(0);
    expect(await api.ok("POST", `/projects/${project.id}/renders`, { ...WEEKS, maxUsd: quote.usd })).toMatchObject({ started: [loaf.id], leftOut: [{ title: "Broken" }] });
    expect((await api.post(`/projects/${project.id}/renders`, { ...WEEKS, maxUsd: 9 })).status).toBe(400);
  });
});

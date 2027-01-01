import { and, asc, desc, eq, gte, lte, ne, sql } from "drizzle-orm";
import { dayName, type WeeklyOffer, weekdayOf } from "@openpromo/shared";
import { dataDb, schema } from "../db";
import { errorMessage, getHybridApi, isFatalForRun } from "../lib/hybridapi";
import { createCreation, readyBrand, type Project } from "./creations";
import { dayBriefs } from "./dates";
import { writeIdeas } from "./writer";

export type Plan = typeof schema.contentPlans.$inferSelect;

/** What the writing calls cost: usual, and at most (docs/costs-and-limits quotes the same). */
const IDEAS_USD = { usual: 0.04, most: 0.06 };
const CREATION_USD = { usual: 0.06, most: 0.1 };
const IDEAS_PER_CALL = 16;
/** Posts written at the same time. */
const WRITERS = 3;
export const MAX_POSTS = 62;

const cents = (usd: number) => Math.max(0, Math.ceil(usd * 100 - 1e-9)) / 100;

/** Posting days by how many posts there are in a week (1 is Monday). */
const WEEKDAYS: Record<number, number[]> = { 1: [2], 2: [2, 4], 3: [1, 3, 5], 4: [1, 2, 4, 5], 5: [1, 2, 3, 4, 5], 6: [1, 2, 3, 4, 5, 6], 7: [1, 2, 3, 4, 5, 6, 7] };

/** With a weekly offer, its weekday takes the place of the nearest posting day. */
export function postingDays(from: string, to: string, perWeek: number, offer?: WeeklyOffer | null): string[] {
  const usual = WEEKDAYS[perWeek]!;
  const near = offer && !usual.includes(offer.weekday) ? usual.toSorted((a, b) => Math.abs(a - offer.weekday) - Math.abs(b - offer.weekday))[0] : undefined;
  const withOffer = usual.map((weekday) => (weekday === near ? offer!.weekday : weekday));
  const days: string[] = [];
  for (let at = Date.parse(from); at <= Date.parse(to); at += 86_400_000) {
    const day = new Date(at).toISOString().slice(0, 10);
    if ((offer?.until && day > offer.until ? usual : withOffer).includes(weekdayOf(day))) days.push(day);
  }
  return days;
}

export function planPrice(posts: number): { usd: number; maxUsd: number } {
  const calls = Math.ceil(posts / IDEAS_PER_CALL);
  return { usd: cents(calls * IDEAS_USD.usual + posts * CREATION_USD.usual), maxUsd: cents(calls * IDEAS_USD.most + posts * CREATION_USD.most) };
}

/** The posting days that have nothing on them yet. */
export async function freeDays({ id: projectId, weeklyOffer }: Project, from: string, to: string, perWeek: number): Promise<string[]> {
  const { creations, ideas } = schema;
  const [made, planned] = await Promise.all([
    dataDb.select({ day: creations.plannedFor }).from(creations).where(and(eq(creations.projectId, projectId), gte(creations.plannedFor, from), lte(creations.plannedFor, to))),
    dataDb.select({ day: ideas.plannedFor }).from(ideas).where(and(eq(ideas.projectId, projectId), ne(ideas.status, "archived"), gte(ideas.plannedFor, from), lte(ideas.plannedFor, to))),
  ]);
  const taken = new Set([...made, ...planned].map((r) => r.day));
  return postingDays(from, to, perWeek, weeklyOffer).filter((day) => !taken.has(day));
}

const ideasOf = (planId: string) => dataDb.select().from(schema.ideas).where(eq(schema.ideas.planId, planId)).orderBy(asc(schema.ideas.plannedFor));

/** The newest plan of a project, with how far it is. */
export async function latestPlan(projectId: string) {
  const [plan] = await dataDb.select().from(schema.contentPlans).where(eq(schema.contentPlans.projectId, projectId)).orderBy(desc(schema.contentPlans.createdAt)).limit(1);
  if (!plan) return null;
  const ideas = await ideasOf(plan.id);
  return { ...plan, total: plan.days.length, written: ideas.filter((i) => i.status === "used").length };
}

/**
 * Sets a call's highest price aside before it starts. In the database, so calls running at once see
 * each other, and one cut off by a restart or an error still counts as if it was paid.
 */
async function reserve(planId: string, usd: number): Promise<"ok" | "stopped" | "price"> {
  const { contentPlans: plans } = schema;
  const [taken] = await dataDb
    .update(plans)
    .set({ reservedUsd: sql`${plans.reservedUsd} + ${usd}` })
    .where(and(eq(plans.id, planId), eq(plans.status, "running"), sql`${plans.spentUsd} + ${plans.reservedUsd} + ${usd} <= ${plans.maxUsd} + 1e-9`))
    .returning({ id: plans.id });
  if (taken) return "ok";
  const [plan] = await dataDb.select({ status: plans.status }).from(plans).where(eq(plans.id, planId));
  return plan?.status === "running" ? "price" : "stopped";
}

/** Swaps what was set aside for what the call really cost. */
const settle = (planId: string, reserved: number, costUsd: number) =>
  dataDb
    .update(schema.contentPlans)
    .set({ spentUsd: sql`${schema.contentPlans.spentUsd} + ${costUsd}`, reservedUsd: sql`greatest(${schema.contentPlans.reservedUsd} - ${reserved}, 0)` })
    .where(eq(schema.contentPlans.id, planId));

const finish = (planId: string, status: "done" | "failed", error: string | null) =>
  dataDb
    .update(schema.contentPlans)
    .set({ status, error, finishedAt: new Date() })
    .where(and(eq(schema.contentPlans.id, planId), eq(schema.contentPlans.status, "running")));

/** Writes the ideas that are missing, one for each day, a batch at a time. */
async function writeMissingIdeas(project: Project, plan: Plan): Promise<"done" | "stopped" | "price"> {
  const briefs = dayBriefs(project, plan.days);
  for (;;) {
    const have = new Set((await ideasOf(plan.id)).map((i) => i.plannedFor));
    const days = plan.days.filter((day) => !have.has(day)).slice(0, IDEAS_PER_CALL);
    if (!days.length) return "done";
    const reserved = await reserve(plan.id, IDEAS_USD.most);
    if (reserved !== "ok") return reserved;
    const earlier = await dataDb.select({ title: schema.ideas.title }).from(schema.ideas).where(eq(schema.ideas.projectId, project.id)).orderBy(desc(schema.ideas.createdAt)).limit(40);
    const hybrid = await getHybridApi({ userId: project.userId, projectId: project.id, feature: "ideas" });
    const { ideas, costUsd } = await writeIdeas(hybrid, { brand: readyBrand(project), count: days.length, types: plan.types, channel: plan.channel ?? undefined, notes: plan.notes || undefined, days: days.map((day) => [dayName(day), briefs.get(day)].filter(Boolean).join(": ")), avoidTitles: earlier.map((e) => e.title) });
    if (ideas.length) await dataDb.insert(schema.ideas).values(ideas.map(({ goal, channel, type, title, hook, body, caption, hashtags, cta, pointIds }, i) => ({ projectId: project.id, planId: plan.id, plannedFor: days[i]!, goal, channel, type, title, hook, body, caption, hashtags, cta, pointIds })));
    await settle(plan.id, IDEAS_USD.most, costUsd);
    if (!ideas.length) throw new Error("No ideas came back. Try again in a moment.");
  }
}

/**
 * Writes an idea and then a draft for every day of the plan. Each piece is saved as it is finished,
 * so a restart goes on from there. Nothing is started that could take the plan over the price the
 * user approved; ideas left without a draft stay on the calendar.
 */
export async function runPlan(planId: string): Promise<void> {
  const [plan] = await dataDb
    .update(schema.contentPlans)
    .set({ status: "running" })
    .where(and(eq(schema.contentPlans.id, planId), eq(schema.contentPlans.status, "queued")))
    .returning();
  if (!plan) return;
  const [project] = await dataDb.select().from(schema.projects).where(eq(schema.projects.id, plan.projectId));
  if (!project) return;

  let failed = 0;
  let overPrice = false;
  let fatal: unknown;
  try {
    const ideas = await writeMissingIdeas(project, plan);
    if (ideas === "stopped") return;
    overPrice = ideas === "price";

    const open = (await ideasOf(planId)).filter((i) => i.status === "new");
    const writer = async () => {
      for (let idea = open.shift(); idea && !fatal; idea = open.shift()) {
        const reserved = await reserve(planId, CREATION_USD.most);
        if (reserved === "price") overPrice = true;
        if (reserved !== "ok") return;
        try {
          const { costUsd } = await createCreation(project, { type: idea.type, ideaId: idea.id, voice: true, allowGenerated: true });
          await settle(planId, CREATION_USD.most, costUsd);
        } catch (error) {
          if (isFatalForRun(error)) fatal = error;
          else failed++;
        }
      }
    };
    await Promise.all(Array.from({ length: WRITERS }, writer));
  } catch (error) {
    fatal = error;
  }
  if (fatal) {
    await finish(planId, "failed", errorMessage(fatal));
    return;
  }
  const notes = [failed ? `${failed} ${failed === 1 ? "post" : "posts"} could not be written.` : "", overPrice ? "Stopped before going over the price you approved." : ""].filter(Boolean);
  await finish(planId, "done", notes.length ? `${notes.join(" ")} The ideas are on the calendar: make them from there.` : null);
}

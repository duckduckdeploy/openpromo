import { CREATION_TYPES, creationSpec, estimateSpecUsd, inQuality, MEDIA_QUALITY_KEYS, type CreationType, type MediaQuality } from "@openpromo/shared";
import { and, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dataDb, schema } from "../db";
import { dispatch } from "../jobs/dispatch";
import { requireProject, requireUser } from "../lib/context";
import { badRequest, conflict, isUniqueViolation, notFound, parse, uuidParam } from "../lib/errors";
import { errorMessage, getHybridApi } from "../lib/hybridapi";
import { readyBrand, startRender, type Project } from "../services/creations";
import { plannedPosts } from "../services/export";
import { freeDays, latestPlan, MAX_POSTS, planPrice } from "../services/plan";
import { dayRange } from "./calendar";

const TYPES = Object.keys(CREATION_TYPES) as [CreationType, ...CreationType[]];
const perWeek = z.coerce.number().int().min(1).max(7).default(3);
const usd = z.number().positive().max(10_000);

/** The planned creations of some days that have no current render, and what rendering them costs. */
async function toRender(project: Project, from: string, to: string, mediaQuality?: MediaQuality) {
  const posts = (await plannedPosts(project.id, from, to)).filter((p) => p.state !== "ready");
  const rows = posts.length ? await dataDb.select().from(schema.creations).where(inArray(schema.creations.id, posts.map((p) => p.id))) : [];
  const ready: { creation: (typeof rows)[number]; usd: number }[] = [];
  const leftOut: { id: string; title: string; reason: string }[] = [];
  for (const creation of rows) {
    const error = creation.checks.find((c) => c.level === "error");
    if (creation.status === "rendering") leftOut.push({ id: creation.id, title: creation.title, reason: "already rendering" });
    else if (error) leftOut.push({ id: creation.id, title: creation.title, reason: error.message });
    else {
      const spec = creationSpec.parse(creation.spec);
      ready.push({ creation, usd: estimateSpecUsd(mediaQuality ? inQuality(spec, mediaQuality) : spec) });
    }
  }
  return { ready, leftOut, usd: Math.round(ready.reduce((sum, r) => sum + r.usd, 0) * 100) / 100 };
}

export async function planRoutes(app: FastifyInstance) {
  // How far the newest plan is, and with from and to, what filling those days would cost. Free.
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/plan", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    const query = request.query as Record<string, unknown>;
    let estimate = null;
    if (query.from !== undefined || query.to !== undefined) {
      const { from, to } = parse(dayRange, query);
      const days = await freeDays(project.id, from, to, parse(z.object({ perWeek }), query).perWeek);
      estimate = { days, posts: days.length, ...planPrice(days.length) };
    }
    return { ok: true, data: { latest: await latestPlan(project.id), estimate } };
  });

  // Writes a post for every free posting day, in the background, for at most maxUsd.
  app.post<{ Params: { projectId: string } }>("/projects/:projectId/plan", async (request, reply) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    readyBrand(project);
    const { from, to } = parse(dayRange, request.body);
    const input = parse(
      z.object({ perWeek, types: z.array(z.enum(TYPES)).max(TYPES.length).default([]), channel: z.string().max(40).optional(), notes: z.string().max(2000).default(""), maxUsd: usd }),
      request.body,
    );
    const days = await freeDays(project.id, from, to, input.perWeek);
    if (!days.length) throw badRequest("Every posting day in this time already has a post.");
    if (days.length > MAX_POSTS) throw badRequest(`Up to ${MAX_POSTS} posts can be made at once. Choose fewer days.`);
    await getHybridApi({ userId: project.userId, projectId: project.id, feature: "ideas" });
    const [plan] = await dataDb
      .insert(schema.contentPlans)
      .values({ projectId: project.id, days, types: [...new Set(input.types)], channel: input.channel, notes: input.notes, maxUsd: input.maxUsd })
      .returning()
      .catch((error: unknown) => {
        throw isUniqueViolation(error) ? conflict("Posts are already being written for this project.") : error;
      });
    await dispatch("plan.run", { planId: plan!.id }, (message) => dataDb.update(schema.contentPlans).set({ status: "failed", error: message }).where(eq(schema.contentPlans.id, plan!.id)));
    return reply.status(202).send({ ok: true, data: await latestPlan(project.id) });
  });

  // Starts nothing more. What is being written at that moment is still finished and kept.
  app.post<{ Params: { planId: string } }>("/plans/:planId/stop", async (request) => {
    const user = await requireUser(request);
    const id = uuidParam(request.params.planId, "Plan");
    const [row] = await dataDb.select({ projectId: schema.contentPlans.projectId }).from(schema.contentPlans).where(eq(schema.contentPlans.id, id));
    if (!row) throw notFound("Plan");
    await requireProject(user.id, row.projectId);
    await dataDb.update(schema.contentPlans).set({ status: "stopped", finishedAt: new Date() }).where(and(eq(schema.contentPlans.id, id), inArray(schema.contentPlans.status, ["queued", "running"])));
    return { ok: true, data: await latestPlan(row.projectId) };
  });

  // What rendering every planned creation of these days costs, and which cannot be rendered. Free.
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/renders/estimate", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    const { from, to } = parse(dayRange, request.query);
    const { mediaQuality } = parse(z.object({ mediaQuality: z.enum(MEDIA_QUALITY_KEYS).optional() }), request.query);
    const found = await toRender(project, from, to, mediaQuality);
    return { ok: true, data: { posts: found.ready.map((r) => ({ id: r.creation.id, title: r.creation.title, usd: r.usd })), leftOut: found.leftOut, usd: found.usd } };
  });

  app.post<{ Params: { projectId: string } }>("/projects/:projectId/renders", async (request, reply) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    const { from, to } = parse(dayRange, request.body);
    const input = parse(z.object({ mediaQuality: z.enum(MEDIA_QUALITY_KEYS).optional(), maxUsd: z.number().min(0).max(10_000) }), request.body);
    const found = await toRender(project, from, to, input.mediaQuality);
    if (!found.ready.length) throw badRequest("There is nothing to render in this time.");
    if (found.usd > input.maxUsd + 1e-9) throw conflict(`Rendering these now costs about $${found.usd.toFixed(2)}, more than the $${input.maxUsd.toFixed(2)} you approved. Check the price again.`);
    const started: string[] = [];
    for (const { creation } of found.ready) {
      try {
        await startRender(project, creation, { quality: "final", mediaQuality: input.mediaQuality });
        started.push(creation.id);
      } catch (error) {
        found.leftOut.push({ id: creation.id, title: creation.title, reason: errorMessage(error) });
      }
    }
    return reply.status(202).send({ ok: true, data: { started, leftOut: found.leftOut, usd: found.usd } });
  });
}

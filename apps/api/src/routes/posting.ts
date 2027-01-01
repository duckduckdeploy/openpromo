import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dataDb, schema } from "../db";
import { addDays } from "@openpromo/shared";
import { requireProject, requireSessionUser, requireUser } from "../lib/context";
import { AppError, badRequest, parse } from "../lib/errors";
import { addressProblem } from "../lib/post-json";
import { fixedWindow } from "../lib/visitor";
import { localNow, newSecret, recentDeliveries, secretOf, sendNow, sendTest, type Webhook } from "../services/posting";
import { requireCreation } from "./creations";

type OfProject = { Params: { projectId: string } };
const timezone = z.string().max(60).refine((zone) => {
  try {
    return Boolean(localNow(zone));
  } catch {
    return false;
  }
}, "is not a time zone, such as Europe/Paris");

const hookOf = async (projectId: string) => (await dataDb.select().from(schema.webhooks).where(eq(schema.webhooks.projectId, projectId)))[0];
const shown = (hook: Webhook) => ({ url: hook.url, secret: secretOf(hook), time: hook.time, timezone: hook.timezone, onlyApproved: hook.onlyApproved, startsOn: hook.startsOn });

export async function postingRoutes(app: FastifyInstance) {
  // Where finished posts go, and what was sent. The address often is a password in itself, so only
  // the owner sees it, and the secret, in the dashboard.
  app.get<OfProject>("/projects/:projectId/posting", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
    const hook = await hookOf(project.id);
    return { ok: true, data: { active: Boolean(hook), webhook: hook && project.role === "owner" && user.via === "session" ? shown(hook) : null, deliveries: await recentDeliveries(project.id) } };
  });

  // Set by the owner in the dashboard: an agent with an API key cannot send a client's posts elsewhere.
  app.put<OfProject>("/projects/:projectId/posting", async (request) => {
    const user = await requireSessionUser(request);
    const project = await requireProject(user, request.params.projectId, "owner");
    const input = parse(z.object({ url: z.string().trim().max(2000), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use a time like 09:00"), timezone, onlyApproved: z.boolean().default(false), newSecret: z.boolean().default(false) }), request.body);
    const problem = addressProblem(input.url);
    if (problem) throw badRequest(problem);
    const { newSecret: renew, ...set } = input;
    // When today's time has passed, it starts tomorrow: saving the form never sends anything by itself.
    const now = localNow(input.timezone);
    const startsOn = now.time >= input.time ? addDays(now.day, 1) : now.day;
    const before = await hookOf(project.id);
    const same = before && before.time === input.time && before.timezone === input.timezone;
    const values = { ...set, startsOn: same ? before.startsOn : startsOn, secret: before && !renew ? before.secret : newSecret() };
    const [hook] = await dataDb.insert(schema.webhooks).values({ projectId: project.id, ...values }).onConflictDoUpdate({ target: schema.webhooks.projectId, set: values }).returning();
    return { ok: true, data: shown(hook!) };
  });

  app.delete<OfProject>("/projects/:projectId/posting", async (request) => {
    const user = await requireSessionUser(request);
    const project = await requireProject(user, request.params.projectId, "owner");
    await dataDb.delete(schema.webhooks).where(eq(schema.webhooks.projectId, project.id));
    return { ok: true, data: { deleted: true } };
  });

  const sendAllowed = fixedWindow(30, 10 * 60_000);
  const limit = (userId: string) => {
    if (!sendAllowed(userId)) throw new AppError(429, "rate_limited", "That is a lot of sending. Try again in ten minutes.");
  };

  app.post<OfProject>("/projects/:projectId/posting/test", async (request) => {
    const user = await requireSessionUser(request);
    const project = await requireProject(user, request.params.projectId, "owner");
    const hook = await hookOf(project.id);
    if (!hook) throw badRequest("Save an address first.");
    limit(user.id);
    return { ok: true, data: await sendTest(project, hook) };
  });

  // Hands one post over now. From the dashboard only, as it usually ends up in public.
  app.post<{ Params: { creationId: string } }>("/creations/:creationId/send", async (request) => {
    const user = await requireSessionUser(request);
    const { creation, project } = await requireCreation(user, request.params.creationId);
    limit(user.id);
    return { ok: true, data: await sendNow(project, creation.id) };
  });
}

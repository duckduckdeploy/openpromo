import { and, asc, desc, eq, gte, inArray, lte } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dataDb, schema } from "../db";
import { requireProject, requireUser } from "../lib/context";
import { parse } from "../lib/errors";
import { approvalsOf } from "../services/approvals";
import { plannedDay } from "./creations";

const MAX_DAYS = 400;

/** Two days and everything between them. */
export const dayRange = z
  .object({ from: plannedDay, to: plannedDay })
  .refine((r) => r.to >= r.from, "The last day is before the first.")
  .refine((r) => (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 <= MAX_DAYS, `Ask for at most ${MAX_DAYS} days at a time.`);

export async function calendarRoutes(app: FastifyInstance) {
  /**
   * What is planned between two days: creations, and ideas that nothing has been made from yet.
   * An idea that was made hands its day to the creation, so a post is never listed twice.
   */
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/calendar", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    const { from, to } = parse(dayRange, request.query);

    const { creations, ideas, renders } = schema;
    const [made, open] = await Promise.all([
      dataDb
        .select({ id: creations.id, type: creations.type, title: creations.title, format: creations.format, status: creations.status, caption: creations.caption, plannedFor: creations.plannedFor, ideaId: creations.ideaId })
        .from(creations)
        .where(and(eq(creations.projectId, project.id), gte(creations.plannedFor, from), lte(creations.plannedFor, to)))
        .orderBy(asc(creations.plannedFor), asc(creations.createdAt)),
      dataDb
        .select({ id: ideas.id, type: ideas.type, title: ideas.title, channel: ideas.channel, plannedFor: ideas.plannedFor })
        .from(ideas)
        .where(and(eq(ideas.projectId, project.id), eq(ideas.status, "new"), gte(ideas.plannedFor, from), lte(ideas.plannedFor, to)))
        .orderBy(asc(ideas.plannedFor), asc(ideas.createdAt)),
    ]);

    const ids = made.map((c) => c.id);
    const ideaIds = made.map((c) => c.ideaId).filter((id): id is string => Boolean(id));
    const [done, sources, approvals] = await Promise.all([
      ids.length
        ? dataDb
            .selectDistinctOn([renders.creationId], { creationId: renders.creationId, posterAssetId: renders.posterAssetId, outputAssetIds: renders.outputAssetIds })
            .from(renders)
            .innerJoin(creations, eq(creations.id, renders.creationId))
            .where(and(inArray(renders.creationId, ids), eq(renders.status, "done")))
            // The post's own size makes a better thumbnail than a banner of it.
            .orderBy(renders.creationId, desc(eq(renders.format, creations.format)), desc(renders.createdAt))
        : [],
      ideaIds.length ? dataDb.select({ id: ideas.id, channel: ideas.channel }).from(ideas).where(inArray(ideas.id, ideaIds)) : [],
      approvalsOf(ids),
    ]);
    const posters = new Map(done.map((r) => [r.creationId, r.posterAssetId ?? r.outputAssetIds[0] ?? null]));
    const channels = new Map(sources.map((i) => [i.id, i.channel]));
    return {
      ok: true,
      data: [
        ...made.map(({ ideaId, ...c }) => ({ kind: "creation" as const, ...c, channel: (ideaId && channels.get(ideaId)) || null, posterAssetId: posters.get(c.id) ?? null, approval: approvals.get(c.id)?.status ?? null })),
        ...open.map((i) => ({ kind: "idea" as const, ...i })),
      ].sort((a, b) => a.plannedFor!.localeCompare(b.plannedFor!)),
    };
  });
}

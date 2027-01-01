import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireProject, requireUser } from "../lib/context";
import { parse } from "../lib/errors";
import { createReviewPost, findPlaces, MAX_QUOTE, readReviews, REVIEW_POST_TYPES, savedReviews } from "../services/reviews";

type OfProject = { Params: { projectId: string } };

export async function reviewRoutes(app: FastifyInstance) {
  app.get<OfProject>("/projects/:projectId/reviews", async (request) => {
    const user = await requireUser(request);
    return { ok: true, data: await savedReviews(await requireProject(user.id, request.params.projectId)) };
  });

  app.post<OfProject>("/projects/:projectId/reviews/find", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    const { query } = parse(z.object({ query: z.string().trim().max(200).optional() }), request.body ?? {});
    const { places, costUsd } = await findPlaces(project, query);
    return { ok: true, data: places, costUsd };
  });

  app.post<OfProject>("/projects/:projectId/reviews/refresh", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    const { placeId } = parse(z.object({ placeId: z.string().regex(/^[\w-]{10,300}$/, "is not a Google place id").optional() }), request.body ?? {});
    const { costUsd } = await readReviews(project, placeId);
    return { ok: true, data: await savedReviews(await requireProject(user.id, project.id)), costUsd };
  });

  app.post<OfProject>("/projects/:projectId/reviews/post", async (request, reply) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    const input = parse(z.object({ type: z.enum(REVIEW_POST_TYPES), reviews: z.array(z.object({ id: z.uuid(), quote: z.string().max(MAX_QUOTE).optional() })).min(1).max(5) }), request.body);
    return reply.status(201).send({ ok: true, data: await createReviewPost(project, input) });
  });
}

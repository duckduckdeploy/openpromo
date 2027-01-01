import type { FastifyInstance } from "fastify";
import { requireProject, requireUser } from "../lib/context";
import { parse } from "../lib/errors";
import { occasionsOf } from "../services/dates";
import { dayRange } from "./calendar";

export async function dateRoutes(app: FastifyInstance) {
  // Occasions for the project's country and trade, and its weekly offer. Free: nothing is looked up.
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/dates", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
    const { from, to } = parse(dayRange, request.query);
    return { ok: true, data: { country: project.country, weeklyOffer: project.weeklyOffer, occasions: occasionsOf(project, from, to) } };
  });
}

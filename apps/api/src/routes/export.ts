import type { FastifyInstance, FastifyReply } from "fastify";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { dataDb, schema } from "../db";
import { isSignedExportRequest, signedExportUrl } from "../lib/asset-links";
import { requireProject, requireUser } from "../lib/context";
import { notFound, parse } from "../lib/errors";
import { type ExportPost, exportZip, plannedPosts, postsById, safeName } from "../services/export";
import { dayRange } from "./calendar";
import { requireCreation } from "./creations";

function sendZip(reply: FastifyReply, name: string, posts: ExportPost[]) {
  const zip = exportZip(posts);
  const file = `${safeName(name)}.zip`;
  return reply
    .header("content-type", "application/zip")
    .header("cache-control", "private, no-store")
    .header("content-disposition", `attachment; filename="${file.replace(/[^\w.\- ]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`)
    .send(zip);
}

export async function exportRoutes(app: FastifyInstance) {
  // What a pack of these days holds and what is missing from it, with a link to the zip that works
  // without signing in for a day.
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/export", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    const { from, to } = parse(dayRange, request.query);
    const posts = await plannedPosts(project.id, from, to);
    return {
      ok: true,
      data: {
        url: posts.some((p) => p.files.length) ? signedExportUrl(project.id, from, to) : null,
        posts: posts.map((p) => ({ id: p.id, date: p.date, title: p.title, type: p.type, state: p.state, files: p.files.map((f) => `${p.folder}/${f.name}`) })),
      },
    };
  });

  app.get<{ Params: { projectId: string } }>("/projects/:projectId/export.zip", async (request, reply) => {
    const { from, to } = parse(dayRange, request.query);
    const { projectId } = request.params;
    const [project] = isSignedExportRequest(projectId, from, to, request.query as Record<string, unknown>)
      ? await dataDb.select().from(schema.projects).where(eq(schema.projects.id, projectId))
      : [await requireProject((await requireUser(request)).id, projectId)];
    if (!project) throw notFound("Project");
    return sendZip(reply, `${project.name} ${from} to ${to}`, await plannedPosts(project.id, from, to));
  });

  app.get<{ Params: { creationId: string } }>("/creations/:creationId/export.zip", async (request, reply) => {
    const user = await requireUser(request);
    const { creation } = await requireCreation(user.id, request.params.creationId);
    return sendZip(reply, creation.title, await postsById([creation.id]));
  });
}

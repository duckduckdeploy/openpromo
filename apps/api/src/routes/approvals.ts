import { and, desc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dataDb, schema } from "../db";
import { signedAssetUrl } from "../lib/asset-links";
import { requireAccess, requireProject, requireUser } from "../lib/context";
import { AppError, badRequest, notFound, parse, uuidParam } from "../lib/errors";
import { agencyOf } from "../services/agency";
import { approvalId, approvalUrl, standing } from "../services/approvals";
import { type ExportPost, plannedPosts, postsById } from "../services/export";
import { dayRange } from "./calendar";

const MAX_POSTS = 100;

/** The dashboard's own address serves the files too, so the page works wherever it is opened. */
const filePath = (assetId: string) => {
  const url = new URL(signedAssetUrl(assetId));
  return url.pathname + url.search;
};

async function openLink(token: string) {
  const id = approvalId(token);
  const [row] = id
    ? await dataDb.select({ link: schema.approvalLinks, project: schema.projects }).from(schema.approvalLinks).innerJoin(schema.projects, eq(schema.projects.id, schema.approvalLinks.projectId)).where(eq(schema.approvalLinks.id, id))
    : [];
  if (!row || row.link.expiresAt < new Date()) throw new AppError(404, "link_closed", "This link has expired or was closed. Ask for a new one.");
  return row;
}

export async function approvalRoutes(app: FastifyInstance) {
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/approvals", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
    const links = await dataDb.select().from(schema.approvalLinks).where(eq(schema.approvalLinks.projectId, project.id)).orderBy(desc(schema.approvalLinks.createdAt)).limit(50);
    const items = links.length ? await dataDb.select().from(schema.approvalItems).where(inArray(schema.approvalItems.linkId, links.map((l) => l.id))) : [];
    const posts = new Map((await postsById([...new Set(items.map((i) => i.creationId))])).map((p) => [p.id, p]));
    return {
      ok: true,
      data: links.map((link) => ({
        id: link.id,
        title: link.title,
        url: approvalUrl(link.id),
        expiresAt: link.expiresAt,
        createdAt: link.createdAt,
        posts: items
          .filter((i) => i.linkId === link.id)
          .flatMap((i) => {
            const post = posts.get(i.creationId);
            return post ? [{ creationId: post.id, title: post.title, date: post.date, status: standing(i, post.version), comment: i.comment, reviewer: i.reviewer, decidedAt: i.decidedAt }] : [];
          })
          .sort((a, b) => (a.date ?? "9").localeCompare(b.date ?? "9")),
      })),
    };
  });

  // Makes a page for the client with the finished posts of some days, or chosen ones.
  app.post<{ Params: { projectId: string } }>("/projects/:projectId/approvals", async (request, reply) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
    const input = parse(
      z.object({
        title: z.string().trim().max(120).optional(),
        creationIds: z.array(z.string().uuid()).min(1).max(MAX_POSTS).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        /** How long the link works. */
        days: z.number().int().min(1).max(90).default(30),
      }),
      request.body ?? {},
    );
    let found: ExportPost[];
    if (input.creationIds) {
      const own = await dataDb.select({ id: schema.creations.id }).from(schema.creations).where(and(eq(schema.creations.projectId, project.id), inArray(schema.creations.id, input.creationIds)));
      if (own.length !== new Set(input.creationIds).size) throw notFound("Creation");
      found = await postsById(own.map((c) => c.id));
    } else {
      const { from, to } = parse(dayRange, { from: input.from, to: input.to });
      found = await plannedPosts(project.id, from, to);
    }
    const ready = found.filter((p) => p.files.length);
    if (!ready.length) throw badRequest("There is nothing to show yet: none of these posts has a finished render of its current version.");
    if (ready.length > MAX_POSTS) throw badRequest(`A page can show up to ${MAX_POSTS} posts. Choose fewer days.`);
    const link = await dataDb.transaction(async (tx) => {
      const [created] = await tx
        .insert(schema.approvalLinks)
        .values({ projectId: project.id, title: input.title || `${project.name}: posts for approval`, expiresAt: new Date(Date.now() + input.days * 86_400_000) })
        .returning();
      await tx.insert(schema.approvalItems).values(ready.map((p) => ({ linkId: created!.id, creationId: p.id })));
      return created!;
    });
    return reply.status(201).send({
      ok: true,
      data: { id: link.id, title: link.title, url: approvalUrl(link.id), expiresAt: link.expiresAt, posts: ready.map((p) => ({ creationId: p.id, title: p.title, date: p.date })), leftOut: found.filter((p) => !p.files.length).map((p) => ({ creationId: p.id, title: p.title, state: p.state })) },
    });
  });

  // Closes a link: it stops working at once, and its answers go with it.
  app.delete<{ Params: { linkId: string } }>("/approvals/:linkId", async (request) => {
    const user = await requireUser(request);
    const id = uuidParam(request.params.linkId, "Link");
    const [row] = await dataDb.select({ project: { id: schema.projects.id, userId: schema.projects.userId } }).from(schema.approvalLinks).innerJoin(schema.projects, eq(schema.projects.id, schema.approvalLinks.projectId)).where(eq(schema.approvalLinks.id, id));
    await requireAccess(user, row?.project, "Link");
    await dataDb.delete(schema.approvalLinks).where(eq(schema.approvalLinks.id, id));
    return { ok: true, data: { deleted: true } };
  });

  // ── The client's side: no account, only the link ─────────────────────────
  app.get<{ Params: { token: string } }>("/review/:token", async (request, reply) => {
    const { link, project } = await openLink(request.params.token);
    const items = await dataDb.select().from(schema.approvalItems).where(eq(schema.approvalItems.linkId, link.id));
    const posts = await postsById(items.map((i) => i.creationId));
    reply.header("cache-control", "private, no-store");
    return {
      ok: true,
      data: {
        title: link.title,
        project: project.name,
        agency: await agencyOf(project.userId),
        logo: project.brand?.visual.logoAssetId ? filePath(project.brand.visual.logoAssetId) : null,
        expiresAt: link.expiresAt,
        posts: posts.map((post) => {
          const item = items.find((i) => i.creationId === post.id)!;
          return {
            id: item.id,
            title: post.title,
            type: post.type,
            date: post.date,
            caption: post.caption,
            version: post.version,
            status: standing(item, post.version),
            comment: item.comment,
            reviewer: item.reviewer,
            // Empty while the post is being changed: an old picture must not be approved.
            files: post.files.filter((f) => !f.part).map((f) => ({ url: filePath(f.asset.id), kind: f.asset.kind, format: f.format, poster: f.posterId ? filePath(f.posterId) : null })),
          };
        }),
      },
    };
  });

  app.post<{ Params: { token: string; itemId: string } }>("/review/:token/posts/:itemId", async (request) => {
    const { link } = await openLink(request.params.token);
    const input = parse(
      z
        .object({
          status: z.enum(["approved", "changes"]),
          comment: z.string().trim().max(2000).default(""),
          reviewer: z.string().trim().min(1, "Give your name").max(80),
          /** The version on the client's screen. */
          version: z.string().max(64),
        })
        .refine((v) => v.status !== "changes" || v.comment, { path: ["comment"], message: "Say what should change" }),
      request.body,
    );
    const [item] = await dataDb.select().from(schema.approvalItems).where(and(eq(schema.approvalItems.id, uuidParam(request.params.itemId, "Post")), eq(schema.approvalItems.linkId, link.id)));
    const [post] = item ? await postsById([item.creationId]) : [];
    if (!item || !post) throw notFound("Post");
    if (post.version !== input.version || !post.files.length) throw new AppError(409, "out_of_date", "This post was changed while you were looking at it. Reload the page to see the new version.");
    const [saved] = await dataDb.update(schema.approvalItems).set({ ...input, decidedAt: new Date() }).where(eq(schema.approvalItems.id, item.id)).returning();
    return { ok: true, data: { id: item.id, status: saved!.status, comment: saved!.comment, reviewer: saved!.reviewer } };
  });
}

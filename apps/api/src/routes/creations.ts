import { createHash } from "node:crypto";
import { checkCreation, FIT_SCRIPT, imageDocument } from "@openpromo/render";
import { CREATION_TYPES, creationSpec, estimateTemplateUsd, FORMAT_KEYS, getTemplate, IDEA_GOALS, inQuality, isDay, MEDIA_QUALITY_KEYS, RECIPES, TEMPLATE_GROUPS, TEMPLATE_PREVIEWS, TEMPLATES, type CreationType, type IdeaGoal, type MediaFormat } from "@openpromo/shared";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dataDb, schema } from "../db";
import { dispatch } from "../jobs/dispatch";
import { requireProject, requireUser } from "../lib/context";
import { AppError, badRequest, conflict, isUniqueViolation, notFound, parse, parseChanges, uuidParam } from "../lib/errors";
import { env } from "../env";
import { getHybridApi } from "../lib/hybridapi";
import { approvalsOf } from "../services/approvals";
import { backfillRecipes, chatEdit } from "../services/chat-editor";
import { writeFromTemplate } from "../services/template-writer";
import { writeCreation, writeIdeas, type AssetSummary } from "../services/writer";

type Project = typeof schema.projects.$inferSelect;
type Creation = typeof schema.creations.$inferSelect;

const TYPES = Object.keys(CREATION_TYPES) as [CreationType, ...CreationType[]];
const GOALS = Object.keys(IDEA_GOALS) as [IdeaGoal, ...IdeaGoal[]];
const FORMATS = FORMAT_KEYS as [MediaFormat, ...MediaFormat[]];

/** A day on the content calendar. */
export const plannedDay = z.string().refine(isDay, "use a date such as 2027-01-31");

function readyBrand(project: Project) {
  if (!project.brand) throw conflict(project.brandStatus === "failed" ? `The website could not be read: ${project.brandError ?? "unknown error"}. Read it again first.` : "The brand profile is still being built. Try again in a minute.");
  return project.brand;
}

/** Edits made during a render would be lost: the render saves its own copy of the scenes when its media is ready. */
const renderingConflict = () => conflict("Wait for the render to finish before editing.");
/** The creation as it was read: not rendering, and not changed by anyone since. */
const unchanged = (creation: Creation) => and(eq(schema.creations.id, creation.id), ne(schema.creations.status, "rendering"), eq(schema.creations.revision, creation.revision));
const nextRevision = sql`${schema.creations.revision} + 1`;
const outOfDate = () => new AppError(409, "out_of_date", "This was changed somewhere else in the meantime. Reload it, then make your change again.");
/** Why a write guarded by `unchanged` found nothing to update. */
async function editRefused(creationId: string): Promise<AppError> {
  const [now] = await dataDb.select({ status: schema.creations.status }).from(schema.creations).where(eq(schema.creations.id, creationId));
  return !now ? notFound("Creation") : now.status === "rendering" ? renderingConflict() : outOfDate();
}
/** An edited creation no longer matches its last render. */
const statusAfterEdit = (status: Creation["status"]) => (status === "failed" || status === "done" ? "ready" : status);

export async function requireCreation(userId: string, creationId: string) {
  const [row] = await dataDb
    .select({ creation: schema.creations, project: schema.projects })
    .from(schema.creations)
    .innerJoin(schema.projects, eq(schema.projects.id, schema.creations.projectId))
    .where(eq(schema.creations.id, uuidParam(creationId, "Creation")))
    .limit(1);
  if (!row || row.project.userId !== userId) throw notFound("Creation");
  return row;
}

/** The pictures a writer may use: website screenshots, product photos, uploads, earlier generations. */
async function assetSummaries(projectId: string): Promise<AssetSummary[]> {
  const rows = await dataDb
    .select()
    .from(schema.assets)
    .where(and(eq(schema.assets.projectId, projectId), inArray(schema.assets.role, ["screenshot", "product", "photo", "background", "broll"])))
    .orderBy(desc(schema.assets.createdAt))
    .limit(40);
  return rows.map((a) => ({
    id: a.id,
    role: a.role,
    name: a.name,
    url: typeof a.meta.url === "string" ? a.meta.url : undefined,
    device: typeof a.meta.device === "string" ? a.meta.device : undefined,
    width: a.width,
    height: a.height,
  }));
}

/** The text of the pages the brand was read from, for grounding checks. */
async function pageTexts(projectId: string): Promise<string[]> {
  const rows = await dataDb.select({ markdown: schema.brandPages.markdown }).from(schema.brandPages).where(eq(schema.brandPages.projectId, projectId));
  return rows.map((r) => r.markdown);
}

const FIT_HASH = `sha256-${createHash("sha256").update(FIT_SCRIPT).digest("base64")}`;

export async function creationRoutes(app: FastifyInstance) {
  // ── Ideas ──────────────────────────────────────────────────────────────
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/ideas", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    const rows = await dataDb.select().from(schema.ideas).where(eq(schema.ideas.projectId, project.id)).orderBy(desc(schema.ideas.createdAt)).limit(300);
    return { ok: true, data: rows };
  });

  app.post<{ Params: { projectId: string } }>("/projects/:projectId/ideas", async (request, reply) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    const brand = readyBrand(project);
    const input = parse(
      z.object({
        count: z.number().int().min(1).max(20).default(8),
        goal: z.enum(GOALS).optional(),
        channel: z.string().max(40).optional(),
        type: z.enum(TYPES).optional(),
        notes: z.string().max(2000).optional(),
      }),
      request.body ?? {},
    );
    const existing = await dataDb.select({ title: schema.ideas.title }).from(schema.ideas).where(eq(schema.ideas.projectId, project.id)).limit(60);
    const hybrid = await getHybridApi({ userId: user.id, projectId: project.id, feature: "ideas" });
    const { ideas, costUsd } = await writeIdeas(hybrid, { brand, ...input, avoidTitles: existing.map((e) => e.title) });
    const rows = ideas.length
      ? await dataDb
          .insert(schema.ideas)
          .values(ideas.map((idea) => ({ projectId: project.id, goal: idea.goal, channel: idea.channel, type: idea.type, title: idea.title, hook: idea.hook, body: idea.body, caption: idea.caption, hashtags: idea.hashtags, cta: idea.cta, pointIds: idea.pointIds })))
          .returning()
      : [];
    return reply.status(201).send({ ok: true, data: rows, costUsd });
  });

  app.patch<{ Params: { ideaId: string } }>("/ideas/:ideaId", async (request) => {
    const user = await requireUser(request);
    const [row] = await dataDb.select({ idea: schema.ideas, userId: schema.projects.userId }).from(schema.ideas).innerJoin(schema.projects, eq(schema.projects.id, schema.ideas.projectId)).where(eq(schema.ideas.id, uuidParam(request.params.ideaId, "Idea")));
    if (!row || row.userId !== user.id) throw notFound("Idea");
    const input = parseChanges(
      z.object({
        title: z.string().trim().min(1).max(200).optional(),
        hook: z.string().max(400).optional(),
        body: z.string().max(2000).optional(),
        caption: z.string().max(4000).optional(),
        hashtags: z.array(z.string().max(80)).max(30).optional(),
        status: z.enum(["new", "used", "archived"]).optional(),
        plannedFor: plannedDay.nullable().optional(),
      }),
      request.body,
    );
    const [updated] = await dataDb.update(schema.ideas).set(input).where(eq(schema.ideas.id, row.idea.id)).returning();
    return { ok: true, data: updated };
  });

  app.delete<{ Params: { ideaId: string } }>("/ideas/:ideaId", async (request) => {
    const user = await requireUser(request);
    const [row] = await dataDb.select({ id: schema.ideas.id, userId: schema.projects.userId }).from(schema.ideas).innerJoin(schema.projects, eq(schema.projects.id, schema.ideas.projectId)).where(eq(schema.ideas.id, uuidParam(request.params.ideaId, "Idea")));
    if (!row || row.userId !== user.id) throw notFound("Idea");
    await dataDb.delete(schema.ideas).where(eq(schema.ideas.id, row.id));
    return { ok: true };
  });

  // ── Creations ──────────────────────────────────────────────────────────
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/creations", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    const { type } = parse(z.object({ type: z.enum(TYPES).optional() }), request.query);
    const rows = await dataDb
      .select()
      .from(schema.creations)
      .where(and(eq(schema.creations.projectId, project.id), type ? eq(schema.creations.type, type) : undefined))
      .orderBy(desc(schema.creations.updatedAt))
      .limit(200);
    const renders = rows.length
      ? await dataDb.select().from(schema.renders).where(inArray(schema.renders.creationId, rows.map((r) => r.id))).orderBy(desc(schema.renders.createdAt))
      : [];
    return {
      ok: true,
      data: rows.map((row) => {
        const latest = renders.find((r) => r.creationId === row.id);
        return { ...row, latestRender: latest ? { id: latest.id, status: latest.status, progress: latest.progress, posterAssetId: latest.posterAssetId, outputAssetIds: latest.outputAssetIds, format: latest.format } : null };
      }),
    };
  });

  // The template gallery: every template with its recipe and preview media. Public, no account needed.
  app.get("/templates", async () => ({
    ok: true,
    data: {
      groups: TEMPLATE_GROUPS,
      recipes: RECIPES,
      templates: TEMPLATES.map((t) => ({ ...t, estimateUsd: estimateTemplateUsd(t), previews: TEMPLATE_PREVIEWS[t.id] ?? [] })),
    },
  }));

  // Writes a new creation from an idea or a brief. Takes 10–30 seconds (one writing call).
  app.post<{ Params: { projectId: string } }>("/projects/:projectId/creations", async (request, reply) => {
    const user = await requireUser(request);
    const project = await requireProject(user.id, request.params.projectId);
    const brand = readyBrand(project);
    const input = parse(
      z.object({
        type: z.enum(TYPES),
        format: z.enum(FORMATS).optional(),
        ideaId: z.string().uuid().optional(),
        brief: z.string().max(4000).optional(),
        voice: z.boolean().default(true),
        allowGenerated: z.boolean().default(true),
        /** A gallery template (GET /templates). Without one, the writer picks a structure itself. */
        templateId: z.string().max(60).optional(),
      }),
      request.body,
    );
    const template = input.templateId ? getTemplate(input.templateId) : undefined;
    if (input.templateId && !template) throw badRequest(`No template called ${input.templateId}.`);
    if (template && template.type !== input.type) throw badRequest(`${template.name} makes a ${CREATION_TYPES[template.type].label.toLowerCase()}.`);
    const formats = (template?.formats ?? CREATION_TYPES[input.type].formats) as readonly MediaFormat[];
    const format = input.format ?? formats[0]!;
    if (!formats.includes(format)) throw badRequest(`A ${CREATION_TYPES[input.type].label.toLowerCase()} can be ${formats.join(", ")}.`);
    let brief = input.brief?.trim() ?? "";
    let idea: typeof schema.ideas.$inferSelect | undefined;
    if (input.ideaId) {
      [idea] = await dataDb.select().from(schema.ideas).where(and(eq(schema.ideas.id, input.ideaId), eq(schema.ideas.projectId, project.id)));
      if (!idea) throw notFound("Idea");
      brief = `${idea.title}. Hook: ${idea.hook}. ${idea.body} CTA: ${idea.cta ?? ""}. Selling points: ${idea.pointIds.join(", ")}. ${brief}`;
    }
    if (!brief && !template) throw badRequest("Give a brief, pick an idea or pick a template.");

    const hybrid = await getHybridApi({ userId: user.id, projectId: project.id, feature: `write.${input.type}` });
    const draft = { brand, type: input.type, format, assets: await assetSummaries(project.id), brief, voice: input.voice, allowGenerated: input.allowGenerated };
    const written = template ? await writeFromTemplate(hybrid, { ...draft, templateId: template.id }) : await writeCreation(hybrid, draft);
    const caption = idea && !written.caption.trim() ? `${idea.caption}\n\n${idea.hashtags.map((h) => `#${h}`).join(" ")}` : written.caption;
    const checks = checkCreation({ type: input.type, spec: written.spec, brand, pages: await pageTexts(project.id), caption });
    const [creation] = await dataDb
      .insert(schema.creations)
      .values({ projectId: project.id, ideaId: idea?.id ?? null, type: input.type, title: written.title, format, spec: written.spec, checks, caption, plannedFor: idea?.plannedFor ?? null, status: "ready" })
      .returning();
    if (idea) await dataDb.update(schema.ideas).set({ status: "used" }).where(eq(schema.ideas.id, idea.id));
    return reply.status(201).send({ ok: true, data: creation, costUsd: written.costUsd });
  });

  app.get<{ Params: { creationId: string } }>("/creations/:creationId", async (request) => {
    const user = await requireUser(request);
    const { creation } = await requireCreation(user.id, request.params.creationId);
    const renders = await dataDb.select().from(schema.renders).where(eq(schema.renders.creationId, creation.id)).orderBy(desc(schema.renders.createdAt)).limit(20);
    const approval = (await approvalsOf([creation.id])).get(creation.id) ?? null;
    return { ok: true, data: { ...creation, renders, approval } };
  });

  // Edits by chat: "make it blue", "the owl should wear a red scarf". The model turns the message
  // into edits; only the pictures and clips they touch are made again on the next render.
  app.post<{ Params: { creationId: string } }>("/creations/:creationId/chat", async (request) => {
    const user = await requireUser(request);
    const { creation, project } = await requireCreation(user.id, request.params.creationId);
    if (creation.status === "rendering") throw renderingConflict();
    const brand = readyBrand(project);
    const input = parse(
      z.object({
        message: z.string().trim().min(1).max(2000),
        history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) })).max(20).default([]),
      }),
      request.body,
    );
    const hybrid = await getHybridApi({ userId: user.id, projectId: project.id, feature: "write.chat" });
    const spec = creationSpec.parse(creation.spec);
    const made = await dataDb
      .select({ target: schema.mediaJobs.target, kind: schema.mediaJobs.kind, model: schema.mediaJobs.model, prompt: schema.mediaJobs.prompt, assetId: schema.mediaJobs.assetId, params: schema.mediaJobs.params })
      .from(schema.mediaJobs)
      .where(and(eq(schema.mediaJobs.creationId, creation.id), eq(schema.mediaJobs.status, "done")))
      .orderBy(desc(schema.mediaJobs.createdAt));
    backfillRecipes(spec, made);
    const result = await chatEdit(hybrid, { brand, spec, message: input.message, history: input.history });
    const checks = checkCreation({ type: creation.type, spec: result.spec, brand, pages: await pageTexts(project.id), caption: creation.caption });
    // Checked again on the write: a render or another edit may have come in while the model was answering.
    const [updated] = await dataDb
      .update(schema.creations)
      .set({ spec: result.spec, checks, status: result.changes.length ? statusAfterEdit(creation.status) : creation.status, revision: nextRevision })
      .where(unchanged(creation))
      .returning();
    if (!updated) throw await editRefused(creation.id);
    return { ok: true, data: { reply: result.reply, changes: result.changes, estimateUsd: result.estimateUsd, creation: updated }, costUsd: result.costUsd };
  });

  // Everything being made for a creation, newest attempt per target: cast sheets, keyframes, clips,
  // voice lines and music. The production view polls this while a render runs.
  app.get<{ Params: { creationId: string } }>("/creations/:creationId/production", async (request) => {
    const user = await requireUser(request);
    const { creation } = await requireCreation(user.id, request.params.creationId);
    const jobs = await dataDb
      .select({
        id: schema.mediaJobs.id,
        target: schema.mediaJobs.target,
        kind: schema.mediaJobs.kind,
        model: schema.mediaJobs.model,
        prompt: schema.mediaJobs.prompt,
        status: schema.mediaJobs.status,
        assetId: schema.mediaJobs.assetId,
        costUsd: schema.mediaJobs.costUsd,
        error: schema.mediaJobs.error,
        createdAt: schema.mediaJobs.createdAt,
        finishedAt: schema.mediaJobs.finishedAt,
      })
      .from(schema.mediaJobs)
      .where(eq(schema.mediaJobs.creationId, creation.id))
      .orderBy(desc(schema.mediaJobs.createdAt))
      .limit(200);
    const latest = new Map<string, (typeof jobs)[number]>();
    for (const job of jobs) if (!latest.has(job.target ?? job.id)) latest.set(job.target ?? job.id, job);
    const items = [...latest.values()].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map((j) => ({ ...j, prompt: j.prompt.slice(0, 240) }));
    return { ok: true, data: { items, spentUsd: Math.round(jobs.reduce((sum, j) => sum + (j.costUsd ?? 0), 0) * 10_000) / 10_000 } };
  });

  // Saves edits (text, layouts, pictures, timing, audio). The checks run again on every save.
  app.put<{ Params: { creationId: string } }>("/creations/:creationId", async (request) => {
    const user = await requireUser(request);
    const { creation, project } = await requireCreation(user.id, request.params.creationId);
    const { revision, ...input } = parse(
      z.object({
        spec: creationSpec.optional(),
        title: z.string().trim().min(1).max(200).optional(),
        caption: z.string().max(5000).optional(),
        format: z.enum(FORMATS).optional(),
        /** The revision this edit was made from. When the creation has moved on, the edit is refused. */
        revision: z.number().int().optional(),
      }),
      request.body,
    );
    if (input.format && !(CREATION_TYPES[creation.type].formats as readonly string[]).includes(input.format)) throw badRequest(`This ${creation.type} cannot be ${input.format}.`);
    if (creation.status === "rendering") throw renderingConflict();
    if (revision !== undefined && revision !== creation.revision) throw outOfDate();
    const spec = input.spec ?? creation.spec;
    if (creation.type === "image" && spec.scenes.length > 1) throw badRequest("An image has one scene.");
    const checks = project.brand ? checkCreation({ type: creation.type, spec, brand: project.brand, pages: await pageTexts(project.id), caption: input.caption ?? creation.caption }) : creation.checks;
    const [updated] = await dataDb
      .update(schema.creations)
      .set({ ...input, spec, checks, status: statusAfterEdit(creation.status), revision: nextRevision })
      .where(unchanged(creation))
      .returning();
    if (!updated) throw await editRefused(creation.id);
    return { ok: true, data: updated };
  });

  // The day it is to be posted. Not an edit: the revision, the checks and the last render all stand,
  // so it can also be moved while it renders.
  app.patch<{ Params: { creationId: string } }>("/creations/:creationId", async (request) => {
    const user = await requireUser(request);
    const { creation } = await requireCreation(user.id, request.params.creationId);
    const input = parse(z.object({ plannedFor: plannedDay.nullable() }), request.body);
    const [updated] = await dataDb
      .update(schema.creations)
      .set({ plannedFor: input.plannedFor, updatedAt: creation.updatedAt })
      .where(eq(schema.creations.id, creation.id))
      .returning();
    if (!updated) throw notFound("Creation");
    return { ok: true, data: updated };
  });

  app.delete<{ Params: { creationId: string } }>("/creations/:creationId", async (request) => {
    const user = await requireUser(request);
    const { creation } = await requireCreation(user.id, request.params.creationId);
    await dataDb.delete(schema.creations).where(eq(schema.creations.id, creation.id));
    return { ok: true };
  });

  // A live preview of one scene as HTML, for the editor (no render, nothing spent). Assets load from the API.
  app.get<{ Params: { creationId: string } }>("/creations/:creationId/preview", async (request, reply) => {
    const user = await requireUser(request);
    const { creation, project } = await requireCreation(user.id, request.params.creationId);
    const query = parse(z.object({ scene: z.coerce.number().int().min(0).default(0), format: z.enum(FORMATS).optional() }), request.query);
    const brand = readyBrand(project);
    const ids = new Set<string>();
    if (brand.visual.logoAssetId) ids.add(brand.visual.logoAssetId);
    for (const s of creation.spec.scenes) for (const ref of [s.media, s.background]) if (ref?.assetId) ids.add(ref.assetId);
    const rows = ids.size ? await dataDb.select({ id: schema.assets.id, kind: schema.assets.kind }).from(schema.assets).where(and(eq(schema.assets.projectId, project.id), inArray(schema.assets.id, [...ids]))) : [];
    const files = Object.fromEntries(rows.map((r) => [r.id, { path: `/api/assets/${r.id}/file`, video: r.kind === "video" }]));
    // Only the text-fit script may run, by its hash, and nothing may reach other origins. The policy
    // is in the page as well as the header, because the editor shows the HTML through srcdoc, where
    // response headers do not apply.
    const cdn = env.MEDIA_PUBLIC_URL ? ` ${new URL(env.MEDIA_PUBLIC_URL).origin}` : "";
    const csp = `default-src 'none'; base-uri 'none'; form-action 'none'; img-src 'self' data:${cdn}; media-src 'self'${cdn}; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src '${FIT_HASH}'`;
    const html = imageDocument({ brand, spec: creation.spec, format: query.format ?? creation.format, assets: { files }, csp }, query.scene);
    reply.header("content-security-policy", `${csp}; frame-ancestors 'self'`);
    return reply.type("text/html; charset=utf-8").send(html);
  });

  // ── Renders ────────────────────────────────────────────────────────────
  app.post<{ Params: { creationId: string } }>("/creations/:creationId/renders", async (request, reply) => {
    const user = await requireUser(request);
    const { creation, project } = await requireCreation(user.id, request.params.creationId);
    const brand = readyBrand(project);
    const input = parse(
      z.object({
        format: z.enum(FORMATS).optional(),
        /** Several sizes, made one after the other from the same pictures, voice and music. */
        formats: z.array(z.enum(FORMATS)).min(1).max(FORMATS.length).optional(),
        /** How carefully the file is encoded. */
        quality: z.enum(["draft", "final"]).default("final"),
        /** What the AI media is made in. Another one than last time makes all of it again. */
        mediaQuality: z.enum(MEDIA_QUALITY_KEYS).optional(),
      }),
      request.body ?? {},
    );
    if (input.format && input.formats) throw badRequest("Give format or formats, not both.");
    const [format, ...nextFormats] = [...new Set(input.formats ?? [input.format ?? creation.format])];
    for (const wanted of [format!, ...nextFormats]) {
      if (!(CREATION_TYPES[creation.type].formats as readonly string[]).includes(wanted)) throw badRequest(`This ${creation.type} cannot be ${wanted}.`);
    }
    // Checked again here: the saved checks may predate a brand edit or a change in the rules.
    const saved = creationSpec.parse(creation.spec);
    const spec = input.mediaQuality ? inQuality(saved, input.mediaQuality) : saved;
    const checks = checkCreation({ type: creation.type, spec, brand, pages: await pageTexts(project.id), caption: creation.caption });
    await dataDb.update(schema.creations).set({ checks }).where(eq(schema.creations.id, creation.id));
    const errors = checks.filter((c) => c.level === "error");
    if (errors.length) throw badRequest(`Fix these first: ${errors.map((e) => e.message).join(" ")}`, { checks: errors });
    const [active] = await dataDb.select({ id: schema.renders.id }).from(schema.renders).where(and(eq(schema.renders.creationId, creation.id), inArray(schema.renders.status, ["queued", "running"]))).limit(1);
    if (active) throw conflict("This creation is already rendering.");
    // Spend happens in the job; a key is needed before queuing anything.
    await getHybridApi({ userId: user.id, projectId: project.id, feature: "render", freeOnly: true });
    if (spec !== saved) {
      const [switched] = await dataDb.update(schema.creations).set({ spec, revision: nextRevision }).where(unchanged(creation)).returning({ id: schema.creations.id });
      if (!switched) throw await editRefused(creation.id);
    }
    const [render] = await dataDb
      .insert(schema.renders)
      .values({ projectId: project.id, creationId: creation.id, format: format!, nextFormats, quality: input.quality })
      .returning()
      .catch((error: unknown) => {
        // Two clicks at once both passed the check above; the database lets one through.
        throw isUniqueViolation(error) ? conflict("This creation is already rendering.") : error;
      });
    await dataDb.update(schema.creations).set({ status: "rendering", error: null }).where(eq(schema.creations.id, creation.id));
    await dispatch("render.run", { renderId: render!.id }, async (message) => {
      await dataDb.update(schema.renders).set({ status: "failed", error: message }).where(eq(schema.renders.id, render!.id));
      await dataDb.update(schema.creations).set({ status: "failed", error: message }).where(eq(schema.creations.id, creation.id));
    });
    return reply.status(202).send({ ok: true, data: render });
  });

  app.get<{ Params: { renderId: string } }>("/renders/:renderId", async (request) => {
    const user = await requireUser(request);
    const [row] = await dataDb.select({ render: schema.renders, userId: schema.projects.userId }).from(schema.renders).innerJoin(schema.projects, eq(schema.projects.id, schema.renders.projectId)).where(eq(schema.renders.id, uuidParam(request.params.renderId, "Render")));
    if (!row || row.userId !== user.id) throw notFound("Render");
    return { ok: true, data: row.render };
  });
}

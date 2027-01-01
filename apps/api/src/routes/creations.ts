import { createHash } from "node:crypto";
import { NARRATOR_VOICES } from "../services/template-writer";
import { createPresenter } from "../services/presenter";
import { dayBriefs, occasionBrief, occasionsOf } from "../services/dates";
import { checkCreation, FIT_SCRIPT, imageDocument } from "@openpromo/render";
import { CREATION_TYPES, creationSpec, estimateTemplateUsd, FORMAT_KEYS, IDEA_GOALS, isDay, LANGUAGE_KEYS, MEDIA_QUALITY_KEYS, RECIPES, TEMPLATE_GROUPS, TEMPLATE_PREVIEWS, TEMPLATES, type CreationType, type IdeaGoal, type MediaFormat, addDays, sayAgain, sceneRefs, speakerOf } from "@openpromo/shared";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dataDb, schema } from "../db";
import { type Accessor, requireAccess, requireProject, requireUser } from "../lib/context";
import { badRequest, notFound, parse, parseChanges, uuidParam } from "../lib/errors";
import { env } from "../env";
import { getHybridApi } from "../lib/hybridapi";
import { approvalsOf } from "../services/approvals";
import { backfillRecipes, chatEdit } from "../services/chat-editor";
import { createCreation, editRefused, nextRevision, outOfDate, pageTexts, readyBrand, renderingConflict, startRender, unchanged, type Creation, withOffer } from "../services/creations";
import { translateCreation } from "../services/translate";
import { writeIdeas } from "../services/writer";

const TYPES = Object.keys(CREATION_TYPES) as [CreationType, ...CreationType[]];
const GOALS = Object.keys(IDEA_GOALS) as [IdeaGoal, ...IdeaGoal[]];
const FORMATS = FORMAT_KEYS as [MediaFormat, ...MediaFormat[]];

/** A day on the content calendar. */
export const plannedDay = z.string().refine(isDay, "use a date such as 2027-01-31");

/** An edited creation no longer matches its last render. */
const statusAfterEdit = (status: Creation["status"]) => (status === "failed" || status === "done" ? "ready" : status);

export async function requireCreation(user: Accessor, creationId: string) {
  const [row] = await dataDb
    .select({ creation: schema.creations, project: schema.projects })
    .from(schema.creations)
    .innerJoin(schema.projects, eq(schema.projects.id, schema.creations.projectId))
    .where(eq(schema.creations.id, uuidParam(creationId, "Creation")))
    .limit(1);
  await requireAccess(user, row?.project, "Creation");
  if (!row) throw notFound("Creation");
  return row;
}

const FIT_HASH = `sha256-${createHash("sha256").update(FIT_SCRIPT).digest("base64")}`;

export async function creationRoutes(app: FastifyInstance) {
  // ── Ideas ──────────────────────────────────────────────────────────────
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/ideas", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
    const rows = await dataDb.select().from(schema.ideas).where(eq(schema.ideas.projectId, project.id)).orderBy(desc(schema.ideas.createdAt)).limit(300);
    return { ok: true, data: rows };
  });

  app.post<{ Params: { projectId: string } }>("/projects/:projectId/ideas", async (request, reply) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
    const brand = readyBrand(project);
    const input = parse(
      z.object({
        count: z.number().int().min(1).max(20).default(8),
        goal: z.enum(GOALS).optional(),
        channel: z.string().max(40).optional(),
        type: z.enum(TYPES).optional(),
        notes: z.string().max(2000).optional(),
        plannedFor: plannedDay.optional(),
        occasion: z.string().max(40).optional(),
      }),
      request.body ?? {},
    );
    const { plannedFor, occasion: key, ...asked } = input;
    const from = plannedFor ?? new Date().toISOString().slice(0, 10);
    const occasion = key ? occasionsOf(project, from, addDays(from, 366)).find((o) => o.key === key) : undefined;
    if (key && !occasion) throw badRequest(project.country ? `There is no date called ${key} for this project.` : "Set the project's country first.");
    const brief = occasion ? occasionBrief(occasion, from) : plannedFor ? dayBriefs(project, [plannedFor]).get(plannedFor) : undefined;
    const existing = await dataDb.select({ title: schema.ideas.title }).from(schema.ideas).where(eq(schema.ideas.projectId, project.id)).limit(60);
    const hybrid = await getHybridApi({ userId: project.userId, projectId: project.id, feature: "ideas" });
    const { ideas, costUsd } = await writeIdeas(hybrid, { brand, ...asked, notes: [brief, asked.notes].filter(Boolean).join("\n"), avoidTitles: existing.map((e) => e.title) });
    const rows = ideas.length
      ? await dataDb
          .insert(schema.ideas)
          .values(ideas.map((idea) => ({ projectId: project.id, goal: idea.goal, channel: idea.channel, type: idea.type, title: idea.title, hook: idea.hook, body: idea.body, caption: idea.caption, hashtags: idea.hashtags, cta: idea.cta, pointIds: idea.pointIds, plannedFor })))
          .returning()
      : [];
    return reply.status(201).send({ ok: true, data: rows, costUsd });
  });

  app.patch<{ Params: { ideaId: string } }>("/ideas/:ideaId", async (request) => {
    const user = await requireUser(request);
    const [row] = await dataDb.select({ idea: schema.ideas, project: { id: schema.projects.id, userId: schema.projects.userId } }).from(schema.ideas).innerJoin(schema.projects, eq(schema.projects.id, schema.ideas.projectId)).where(eq(schema.ideas.id, uuidParam(request.params.ideaId, "Idea")));
    await requireAccess(user, row?.project, "Idea");
    if (!row) throw notFound("Idea");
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
    const [row] = await dataDb.select({ id: schema.ideas.id, project: { id: schema.projects.id, userId: schema.projects.userId } }).from(schema.ideas).innerJoin(schema.projects, eq(schema.projects.id, schema.ideas.projectId)).where(eq(schema.ideas.id, uuidParam(request.params.ideaId, "Idea")));
    await requireAccess(user, row?.project, "Idea");
    if (!row) throw notFound("Idea");
    await dataDb.delete(schema.ideas).where(eq(schema.ideas.id, row.id));
    return { ok: true };
  });

  // ── Creations ──────────────────────────────────────────────────────────
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/creations", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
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
    const project = await requireProject(user, request.params.projectId);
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
    const { creation, costUsd } = await createCreation(project, input);
    return reply.status(201).send({ ok: true, data: creation, costUsd });
  });

  app.get<{ Params: { creationId: string } }>("/creations/:creationId", async (request) => {
    const user = await requireUser(request);
    const { creation } = await requireCreation(user, request.params.creationId);
    const renders = await dataDb.select().from(schema.renders).where(eq(schema.renders.creationId, creation.id)).orderBy(desc(schema.renders.createdAt)).limit(20);
    const approval = (await approvalsOf([creation.id])).get(creation.id) ?? null;
    return { ok: true, data: { ...creation, renders, approval } };
  });

  // Edits by chat: "make it blue", "the owl should wear a red scarf". The model turns the message
  // into edits; only the pictures and clips they touch are made again on the next render.
  app.post<{ Params: { creationId: string } }>("/creations/:creationId/chat", async (request) => {
    const user = await requireUser(request);
    const { creation, project } = await requireCreation(user, request.params.creationId);
    if (creation.status === "rendering") throw renderingConflict();
    const brand = readyBrand(project);
    const input = parse(
      z.object({
        message: z.string().trim().min(1).max(2000),
        history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) })).max(20).default([]),
      }),
      request.body,
    );
    const hybrid = await getHybridApi({ userId: project.userId, projectId: project.id, feature: "write.chat" });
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
    const { creation } = await requireCreation(user, request.params.creationId);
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

  // A photo that says a script. Free: rendering pays for the voice and the clip (estimateUsd).
  app.post<{ Params: { projectId: string } }>("/projects/:projectId/presenter", async (request, reply) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
    const input = parse(
      z.object({
        assetId: z.uuid(),
        script: z.string().trim().min(10).max(600),
        type: z.enum(["reel", "promo"]).default("reel"),
        title: z.string().trim().min(1).max(200).optional(),
        voice: z.enum(Object.keys(NARRATOR_VOICES) as [keyof typeof NARRATOR_VOICES]).optional(),
        consent: z.literal(true, "must be true: the person in the photo agreed to speak in this video, or is not a real person"),
      }),
      request.body,
    );
    const { creation, estimateUsd } = await createPresenter(project, user.id, input);
    return reply.status(201).send({ ok: true, data: { ...creation, estimateUsd } });
  });

  // Saves edits (text, layouts, pictures, timing, audio). The checks run again on every save.
  app.put<{ Params: { creationId: string } }>("/creations/:creationId", async (request) => {
    const user = await requireUser(request);
    const { creation, project } = await requireCreation(user, request.params.creationId);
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
    // Other words for a presenter need another clip, also when the editor did not ask for one.
    for (const scene of input.spec?.scenes ?? []) {
      const before = creation.spec.scenes.find((s) => s.id === scene.id);
      if (before && before.dialogue !== scene.dialogue && speakerOf(scene)?.assetId === speakerOf(before)?.assetId) sayAgain(scene);
    }
    if (creation.type === "image" && spec.scenes.length > 1) throw badRequest("An image has one scene.");
    const checks = project.brand ? checkCreation({ type: creation.type, spec, brand: withOffer(project, project.brand), pages: await pageTexts(project.id), caption: input.caption ?? creation.caption }) : creation.checks;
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
    const { creation } = await requireCreation(user, request.params.creationId);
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
    const { creation } = await requireCreation(user, request.params.creationId);
    await dataDb.delete(schema.creations).where(eq(schema.creations.id, creation.id));
    return { ok: true };
  });

  // A live preview of one scene as HTML, for the editor (no render, nothing spent). Assets load from the API.
  app.get<{ Params: { creationId: string } }>("/creations/:creationId/preview", async (request, reply) => {
    const user = await requireUser(request);
    const { creation, project } = await requireCreation(user, request.params.creationId);
    const query = parse(z.object({ scene: z.coerce.number().int().min(0).default(0), format: z.enum(FORMATS).optional() }), request.query);
    const brand = readyBrand(project);
    const ids = new Set<string>();
    if (brand.visual.logoAssetId) ids.add(brand.visual.logoAssetId);
    // A presenter whose clip is not made yet is shown as the photo.
    for (const ref of creation.spec.scenes.flatMap(sceneRefs)) if (ref.generate?.speaks) ref.assetId = ref.generate.sourceAssetId;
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

  // The same creation in another language, as a copy that reuses its pictures, clips and music.
  app.post<{ Params: { creationId: string } }>("/creations/:creationId/translate", async (request, reply) => {
    const user = await requireUser(request);
    const { creation, project } = await requireCreation(user, request.params.creationId);
    const { language } = parse(z.object({ language: z.enum(LANGUAGE_KEYS) }), request.body);
    const { creation: made, notes, costUsd } = await translateCreation(project, creation, language);
    return reply.status(201).send({ ok: true, data: { ...made, notes }, costUsd });
  });

  // ── Renders ────────────────────────────────────────────────────────────
  app.post<{ Params: { creationId: string } }>("/creations/:creationId/renders", async (request, reply) => {
    const user = await requireUser(request);
    const { creation, project } = await requireCreation(user, request.params.creationId);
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
    return reply.status(202).send({ ok: true, data: await startRender(project, creation, input) });
  });

  app.get<{ Params: { renderId: string } }>("/renders/:renderId", async (request) => {
    const user = await requireUser(request);
    const [row] = await dataDb.select({ render: schema.renders, project: { id: schema.projects.id, userId: schema.projects.userId } }).from(schema.renders).innerJoin(schema.projects, eq(schema.projects.id, schema.renders.projectId)).where(eq(schema.renders.id, uuidParam(request.params.renderId, "Render")));
    await requireAccess(user, row?.project, "Render");
    if (!row) throw notFound("Render");
    return { ok: true, data: row.render };
  });
}

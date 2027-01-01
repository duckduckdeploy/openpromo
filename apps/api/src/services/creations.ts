import { checkCreation } from "@openpromo/render";
import { CREATION_TYPES, creationSpec, getTemplate, inQuality, type CreationType, type MediaFormat, type MediaQuality, type BrandProfile, offerText } from "@openpromo/shared";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { dataDb, schema } from "../db";
import { dispatch } from "../jobs/dispatch";
import { AppError, badRequest, conflict, isUniqueViolation, notFound } from "../lib/errors";
import { getHybridApi } from "../lib/hybridapi";
import { writeFromTemplate } from "./template-writer";
import { writeCreation, type AssetSummary } from "./writer";

/** Writing a creation and starting its render: used by the routes and by the job that makes a month. */
import { requireConsent } from "./presenter";

export type Project = typeof schema.projects.$inferSelect;
export type Creation = typeof schema.creations.$inferSelect;

export function readyBrand(project: Project) {
  if (!project.brand) throw conflict(project.brandStatus === "failed" ? `The website could not be read: ${project.brandError ?? "unknown error"}. Read it again first.` : "The brand profile is still being built. Try again in a minute.");
  return withOffer(project, project.brand);
}

/** The weekly offer counts as one of the brand's own, for writing and for checking what was written. */
export function withOffer({ weeklyOffer: offer }: Project, brand: BrandProfile): BrandProfile {
  if (!offer || (offer.until && offer.until < new Date().toISOString().slice(0, 10))) return brand;
  return { ...brand, positioning: { ...brand.positioning, offers: [offerText(offer), ...brand.positioning.offers] } };
}

/** Edits made during a render would be lost: the render saves its own copy of the scenes when its media is ready. */
export const renderingConflict = () => conflict("Wait for the render to finish before editing.");
/** The creation as it was read: not rendering, and not changed by anyone since. */
export const unchanged = (creation: Creation) => and(eq(schema.creations.id, creation.id), ne(schema.creations.status, "rendering"), eq(schema.creations.revision, creation.revision));
export const nextRevision = sql`${schema.creations.revision} + 1`;
export const outOfDate = () => new AppError(409, "out_of_date", "This was changed somewhere else in the meantime. Reload it, then make your change again.");
/** Why a write guarded by `unchanged` found nothing to update. */
export async function editRefused(creationId: string): Promise<AppError> {
  const [now] = await dataDb.select({ status: schema.creations.status }).from(schema.creations).where(eq(schema.creations.id, creationId));
  return !now ? notFound("Creation") : now.status === "rendering" ? renderingConflict() : outOfDate();
}
/** The pictures a writer may use: website screenshots, product photos, uploads, earlier generations. */
export async function assetSummaries(projectId: string): Promise<AssetSummary[]> {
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

/** The text of the pages the brand was read from, and of its Google reviews, for grounding checks. */
export async function pageTexts(projectId: string): Promise<string[]> {
  const rows = await dataDb.select({ markdown: schema.brandPages.markdown }).from(schema.brandPages).where(eq(schema.brandPages.projectId, projectId));
  const reviews = await dataDb.select({ rating: schema.reviews.rating, text: schema.reviews.text }).from(schema.reviews).where(eq(schema.reviews.projectId, projectId));
  return [...rows.map((r) => r.markdown), ...reviews.map((r) => `${r.rating} stars. ${r.text}`)];
}

export type NewCreation = { type: CreationType; format?: MediaFormat; ideaId?: string; brief?: string; voice: boolean; allowGenerated: boolean; templateId?: string };

/** Writes a creation from an idea, a brief or a template, and saves it. One paid writing call. */
export async function createCreation(project: Project, input: NewCreation): Promise<{ creation: Creation; costUsd: number }> {
  const brand = readyBrand(project);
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

  const hybrid = await getHybridApi({ userId: project.userId, projectId: project.id, feature: `write.${input.type}` });
  const draft = { brand, type: input.type, format, assets: await assetSummaries(project.id), brief, voice: input.voice, allowGenerated: input.allowGenerated };
  const written = template ? await writeFromTemplate(hybrid, { ...draft, templateId: template.id }) : await writeCreation(hybrid, draft);
  const caption = idea && !written.caption.trim() ? `${idea.caption}\n\n${idea.hashtags.map((h) => `#${h}`).join(" ")}` : written.caption;
  const checks = checkCreation({ type: input.type, spec: written.spec, brand, pages: await pageTexts(project.id), caption });
  const [creation] = await dataDb
    .insert(schema.creations)
    .values({ projectId: project.id, ideaId: idea?.id ?? null, type: input.type, title: written.title, format, spec: written.spec, checks, caption, plannedFor: idea?.plannedFor ?? null, status: "ready" })
    .returning();
  if (idea) await dataDb.update(schema.ideas).set({ status: "used" }).where(eq(schema.ideas.id, idea.id));
  return { creation: creation!, costUsd: written.costUsd };
}

export type RenderRequest = { format?: MediaFormat; formats?: MediaFormat[]; quality: "draft" | "final"; mediaQuality?: MediaQuality };

/** Checks a creation and queues its render. */
export async function startRender(project: Project, creation: Creation, input: RenderRequest) {
  const brand = readyBrand(project);
  if (input.format && input.formats) throw badRequest("Give format or formats, not both.");
  const [format, ...nextFormats] = [...new Set(input.formats ?? [input.format ?? creation.format])];
  for (const wanted of [format!, ...nextFormats]) {
    if (!(CREATION_TYPES[creation.type].formats as readonly string[]).includes(wanted)) throw badRequest(`This ${creation.type} cannot be ${wanted}.`);
  }
  // Checked again here: the saved checks may predate a brand edit or a change in the rules.
  const saved = creationSpec.parse(creation.spec);
  const spec = input.mediaQuality ? inQuality(saved, input.mediaQuality) : saved;
  await requireConsent(project.id, spec);
  const checks = checkCreation({ type: creation.type, spec, brand, pages: await pageTexts(project.id), caption: creation.caption });
  await dataDb.update(schema.creations).set({ checks }).where(eq(schema.creations.id, creation.id));
  const errors = checks.filter((c) => c.level === "error");
  if (errors.length) throw badRequest(`Fix these first: ${errors.map((e) => e.message).join(" ")}`, { checks: errors });
  const [active] = await dataDb.select({ id: schema.renders.id }).from(schema.renders).where(and(eq(schema.renders.creationId, creation.id), inArray(schema.renders.status, ["queued", "running"]))).limit(1);
  if (active) throw conflict("This creation is already rendering.");
  // Spend happens in the job; a key is needed before queuing anything.
  await getHybridApi({ userId: project.userId, projectId: project.id, feature: "render", freeOnly: true });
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
  return render!;
}

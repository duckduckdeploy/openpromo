import { checkCreation, readingSeconds } from "@openpromo/render";
import { CREATION_TYPES, creationSpec, type CreationSpec, estimateSpecUsd, sceneRefs, spokenSeconds } from "@openpromo/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { dataDb, schema } from "../db";
import { badRequest, notFound } from "../lib/errors";
import { type Creation, pageTexts, type Project, readyBrand } from "./creations";

/**
 * A talking presenter: one photo says a script to camera. A photo only speaks after someone confirmed
 * that the person agreed, or is not a real person. That is kept with the photo, with who said so, and
 * looked at again when a render starts, so no other way of editing a creation gets around it.
 */

const consentOf = (meta: Record<string, unknown>) => Boolean(meta.speakingConsent);

export type NewPresenter = { assetId: string; script: string; type: "reel" | "promo"; title?: string; voice?: string };

export async function createPresenter(project: Project, userId: string, input: NewPresenter): Promise<{ creation: Creation; estimateUsd: number }> {
  const brand = readyBrand(project);
  const { assets } = schema;
  const [photo] = await dataDb.select().from(assets).where(and(eq(assets.id, input.assetId), eq(assets.projectId, project.id)));
  if (!photo) throw notFound("Photo");
  if (photo.kind !== "image" || photo.mime === "image/svg+xml") throw badRequest("Choose a photo of a person (PNG, JPEG or WebP).");

  const cta = brand.positioning.ctas[0] ?? "";
  const ending = { headline: brand.identity.tagline || brand.identity.name, cta };
  const spec = creationSpec.parse({
    scenes: [
      {
        id: "s1",
        layout: "full",
        text: {},
        dialogue: input.script,
        durationMs: Math.min(30_000, Math.round(spokenSeconds(input.script) * 1000)),
        media: { keepAudio: true, generate: { kind: "video", prompt: "Speaks to the camera, friendly and natural, with small nods and steady eye contact", speaks: true, sourceAssetId: photo.id } },
      },
      { id: "s2", layout: "cta", text: ending, durationMs: Math.max(2500, Math.ceil(readingSeconds({ text: { eyebrow: "", body: "", stat: "", bullets: [], attribution: "", ...ending } }) * 10) * 100) },
    ],
    audio: { voice: { voice: input.voice ?? null } },
    posterSceneId: "s1",
  });
  const checks = checkCreation({ type: input.type, spec, brand, pages: await pageTexts(project.id), caption: "" });
  const title = input.title || `Presenter: ${input.script.split(/\s+/).slice(0, 6).join(" ")}`;
  const creation = await dataDb.transaction(async (tx) => {
    await tx.update(assets).set({ meta: sql`${assets.meta} || ${JSON.stringify({ speakingConsent: { by: userId, at: new Date().toISOString() } })}::jsonb` }).where(eq(assets.id, photo.id));
    const [made] = await tx
      .insert(schema.creations)
      .values({ projectId: project.id, type: input.type, title: title.slice(0, 200), format: CREATION_TYPES[input.type].formats[0]!, spec, checks, caption: "", status: "ready" })
      .returning();
    return made!;
  });
  return { creation, estimateUsd: estimateSpecUsd(spec) };
}

/** Refuses a render that would make a photo speak without that confirmation. */
export async function requireConsent(projectId: string, spec: CreationSpec): Promise<void> {
  const ids = [...new Set(spec.scenes.flatMap(sceneRefs).flatMap((ref) => (ref.generate?.speaks ? [ref.generate.sourceAssetId] : [])))];
  if (!ids.length) return;
  const known = ids.filter((id): id is string => Boolean(id));
  const { assets } = schema;
  const photos = known.length ? await dataDb.select({ id: assets.id, meta: assets.meta }).from(assets).where(and(eq(assets.projectId, projectId), inArray(assets.id, known), eq(assets.kind, "image"))) : [];
  if (photos.length < ids.length) throw badRequest("The presenter's photo is no longer in the library. Choose another one.");
  if (!photos.every((p) => consentOf(p.meta))) throw badRequest("Nobody confirmed that the person in this photo agreed to speak in a video. Make it from Talking presenter, where you confirm that.");
}

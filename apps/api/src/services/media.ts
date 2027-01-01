import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_MEDIA_MODELS, isHybridApiError, mediaModel, runMediaJob, type MediaKind, type MediaOptions } from "@openpromo/hybridapi";
import { and, desc, eq } from "drizzle-orm";
import { dataDb, schema } from "../db";
import type { AssetKind, AssetRole } from "../db/data-schema";
import sharp from "sharp";
import { ffmpeg, inputArgs } from "../lib/ffmpeg";
import { assetExists, localFile, readAsset, referenceSheet, saveAsset, type Asset } from "../lib/media-store";
import { getHybridApi, settleJob } from "../lib/hybridapi";

/**
 * Generated media: one HybridAPI job per picture, clip, voice line or music bed. Each job is a row
 * (media_jobs), so a restart picks up a job HybridAPI is still working on instead of paying for it
 * again, and the same request made twice for a project reuses the first result.
 */

export type GenerateRequest = {
  projectId: string;
  userId: string;
  creationId?: string | null;
  /** Where the result goes, e.g. "scene:s2:background". */
  target?: string | null;
  kind: MediaKind;
  role: AssetRole;
  prompt: string;
  model?: string | null;
  options?: MediaOptions;
  /** Brand images (logo, product) to show the model; combined into one reference picture. */
  referenceAssetIds?: string[];
  /** Crop a single reference to this size first (a video's first frame). */
  referenceSize?: { width: number; height: number };
  /** What the person in the picture says, for a lip-sync model. */
  speechAssetId?: string;
  /** A name for the library. */
  name?: string;
  /** A higher number asks for another result of the same request (GenerateSpec.take). */
  take?: number;
  /** Pay again even if the same request was made before. */
  fresh?: boolean;
};

const ASSET_KIND: Record<MediaKind, AssetKind> = { image: "image", video: "video", speech: "audio", music: "audio" };

function cacheKey(request: GenerateRequest, model: string): string {
  const payload = JSON.stringify([model, request.prompt, request.options ?? {}, [...(request.referenceAssetIds ?? [])].sort(), ...(request.take ? [request.take] : []), ...(request.speechAssetId ? [{ speech: request.speechAssetId }] : [])]);
  return createHash("sha256").update(payload).digest("hex").slice(0, 40);
}

/** A picture cropped to a clip's shape, for image-to-video. */
async function firstFrame(image: Buffer, size: { width: number; height: number }) {
  const png = await sharp(image).resize(size.width, size.height, { fit: "cover", position: "attention" }).png().toBuffer();
  return { mimeType: "image/png", base64: png.toString("base64") };
}

/** A voice line as WAV: what lip-sync models take, and its exact length can be read, so its price is known. */
async function spokenLine(projectId: string, id: string) {
  const [asset] = await dataDb.select().from(schema.assets).where(and(eq(schema.assets.id, id), eq(schema.assets.projectId, projectId)));
  const source = asset && (await localFile(asset));
  if (!source) throw new Error("The voice line of this scene has gone. Render again.");
  const dir = await mkdtemp(path.join(tmpdir(), "openpromo-speech-"));
  try {
    const wav = path.join(dir, "line.wav");
    await ffmpeg(["-y", ...(await inputArgs(source)), "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", wav]);
    return { mimeType: "audio/wav", base64: (await readFile(wav)).toString("base64") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function loadReferences(projectId: string, ids: string[]): Promise<Buffer[]> {
  const out: Buffer[] = [];
  for (const id of ids.slice(0, 4)) {
    const [asset] = await dataDb
      .select()
      .from(schema.assets)
      .where(and(eq(schema.assets.id, id), eq(schema.assets.projectId, projectId)))
      .limit(1);
    if (asset?.kind === "image") out.push(await readAsset(asset));
  }
  return out;
}

const isUpstreamFailure = (error: unknown) =>
  isHybridApiError(error) && error.code === "MEDIA_JOB_FAILED" && /upstream data provider error|internal error|temporarily unavailable|try again/i.test(error.message);

/** HybridAPI no longer has the job (results are kept for an hour), so waiting for it is pointless. */
const isGone = (error: unknown) => isHybridApiError(error) && (error.isNotFound || error.code === "JOB_NOT_FOUND" || error.code === "JOB_EXPIRED");

// The same picture asked for by two scenes at once is made, and paid for, once.
const making = new Map<string, Promise<Asset>>();

/** Makes (or reuses) one generated asset. Throws on failure; failed jobs are not billed. */
export async function generateAsset(request: GenerateRequest): Promise<Asset> {
  const model = request.model ?? DEFAULT_MEDIA_MODELS[request.kind];
  const key = cacheKey(request, model);
  if (request.fresh) return makeAsset(request, model, key);
  const flight = `${request.projectId}:${key}`;
  const pending = making.get(flight) ?? makeAsset(request, model, key).finally(() => making.delete(flight));
  making.set(flight, pending);
  return pending;
}

async function makeAsset(request: GenerateRequest, model: string, key: string): Promise<Asset> {
  if (!request.fresh) {
    const [done] = await dataDb
      .select()
      .from(schema.mediaJobs)
      .where(and(eq(schema.mediaJobs.projectId, request.projectId), eq(schema.mediaJobs.cacheKey, key), eq(schema.mediaJobs.status, "done")))
      .orderBy(desc(schema.mediaJobs.createdAt))
      .limit(1);
    if (done?.assetId) {
      const [asset] = await dataDb.select().from(schema.assets).where(eq(schema.assets.id, done.assetId)).limit(1);
      if (asset && (await assetExists(asset))) return asset;
    }
  }

  // A job submitted before a restart and still open is resumed rather than submitted again.
  const [open] = await dataDb
    .select()
    .from(schema.mediaJobs)
    .where(and(eq(schema.mediaJobs.projectId, request.projectId), eq(schema.mediaJobs.cacheKey, key), eq(schema.mediaJobs.status, "running")))
    .orderBy(desc(schema.mediaJobs.createdAt))
    .limit(1);

  const [job] = open
    ? [open]
    : await dataDb
        .insert(schema.mediaJobs)
        .values({
          projectId: request.projectId,
          userId: request.userId,
          creationId: request.creationId ?? null,
          target: request.target ?? null,
          kind: ASSET_KIND[request.kind],
          role: request.role,
          model,
          prompt: request.prompt,
          params: { options: request.options ?? {}, references: request.referenceAssetIds ?? [] },
          cacheKey: key,
          status: "running",
        })
        .returning();
  // What HybridAPI knows this job as, kept up to date so a failure below can tell whether one is out there.
  let yepJobId = open?.yepJobId ?? null;
  if (yepJobId && open!.costUsd > 0) settleJob(yepJobId);

  try {
    // freeOnly: collecting a job that is already paid for must work with the budget used up. A new
    // submit is still checked against it.
    const hybrid = await getHybridApi({ userId: request.userId, projectId: request.projectId, feature: `media.${request.kind}`, freeOnly: true });
    const references = request.referenceAssetIds?.length ? await loadReferences(request.projectId, request.referenceAssetIds) : [];
    const usable = references.length && mediaModel(model)?.acceptsImage !== false;
    const imageData = !usable
      ? undefined
      : request.referenceSize && references.length === 1
        ? await firstFrame(references[0]!, request.referenceSize)
        : await referenceSheet(references);
    const audioData = request.speechAssetId ? await spokenLine(request.projectId, request.speechAssetId) : undefined;
    const run = (jobId?: string) =>
      runMediaJob(
        hybrid,
        { model, prompt: request.prompt, options: request.options, imageData, audioData },
        {
          jobId,
          pollMs: request.kind === "video" ? 5000 : 2000,
          // Busy video queues can hold a clip for 20 minutes or more before it starts.
          timeoutMs: (request.kind === "video" ? 45 : 15) * 60_000,
          onSubmitted: async (id) => {
            yepJobId = id;
            await dataDb.update(schema.mediaJobs).set({ yepJobId: id, error: null }).where(eq(schema.mediaJobs.id, job!.id));
          },
        },
      );
    let result: Awaited<ReturnType<typeof runMediaJob>>;
    for (let attempt = 0; ; attempt++) {
      try {
        result = await run(attempt === 0 ? (yepJobId ?? undefined) : undefined);
        break;
      } catch (error) {
        // A job from an earlier run that HybridAPI has since dropped: start a new one.
        if (attempt === 0 && open?.yepJobId && isGone(error)) {
          settleJob(open.yepJobId);
          yepJobId = null;
          continue;
        }
        // "Upstream data provider error" is the model's provider failing, not the request: it is
        // not billed, and a new submit usually works. Safety refusals and bad requests fail at once.
        if (attempt >= 2 || !isUpstreamFailure(error)) throw error;
        yepJobId = null;
      }
    }
    if (!result.file) {
      yepJobId = null; // Finished, and asking again would return the same nothing.
      throw new Error("The model returned no file");
    }
    // Paid for from here on: if saving fails, the next attempt collects this job's file again.
    await dataDb.update(schema.mediaJobs).set({ costUsd: result.costUsd }).where(eq(schema.mediaJobs.id, job!.id));
    const asset = await saveAsset({
      projectId: request.projectId,
      source: "generated",
      role: request.role,
      name: request.name ?? request.prompt.slice(0, 80),
      bytes: result.file.bytes,
      mime: result.file.mimeType,
      model,
      prompt: request.prompt,
      costUsd: result.costUsd,
      meta: { options: request.options ?? {}, references: request.referenceAssetIds ?? [], ...(result.text ? { text: result.text } : {}) },
      creationId: request.creationId ?? null,
    });
    await dataDb
      .update(schema.mediaJobs)
      .set({ status: "done", assetId: asset.id, costUsd: result.costUsd, finishedAt: new Date() })
      .where(eq(schema.mediaJobs.id, job!.id));
    return asset;
  } catch (error) {
    // Only HybridAPI saying so ends a job it has accepted. After a timeout, a lost connection or a full
    // disk the job may still finish and be billed, so the row stays open and the next render resumes it.
    const resumable = yepJobId !== null && !isGone(error) && !(isHybridApiError(error) && error.code === "MEDIA_JOB_FAILED");
    await dataDb
      .update(schema.mediaJobs)
      .set({ error: (error as Error).message.slice(0, 1000), ...(resumable ? {} : { status: "failed" as const, finishedAt: new Date() }) })
      .where(eq(schema.mediaJobs.id, job!.id));
    throw error;
  }
}

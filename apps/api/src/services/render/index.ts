import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { backdropOf, captionCues, captionLimits, captionPreset, imageDocument, toSrt, videoDocument, type CaptionCue, type DocumentInput, type RenderAssets, type SpokenLine, type VoiceClip } from "@openpromo/render";
import { clipOptions, CREATION_TYPES, creationSpec, drawsClipsAsStills, getTemplate, imageModelFor, MEDIA_FORMATS, presenterModelFor, speakerOf, speechModelFor, videoModelFor, type BrandProfile, type CreationSpec, type MediaFormat, type MediaRef } from "@openpromo/shared";
import { nearestAspectRatio } from "@openpromo/hybridapi";
import { and, eq, inArray, sql } from "drizzle-orm";
import puppeteer from "puppeteer";
import { dataDb, schema } from "../../db";
import { env } from "../../env";
import { ffmpeg, inputArgs, mediaDurationMs, voicedSpans } from "../../lib/ffmpeg";
import { localFile, mediaRoot, saveAsset, type Asset } from "../../lib/media-store";
import { errorMessage } from "../../lib/hybridapi";
import { withPage } from "../browser";
import { generateAsset, type GenerateRequest } from "../media";

type Creation = typeof schema.creations.$inferSelect;
type Project = typeof schema.projects.$inferSelect;
type Render = typeof schema.renders.$inferSelect;

const require = createRequire(import.meta.url);

/**
 * Tells Hyperframes which ffmpeg, ffprobe and Chrome to use. It never takes them from node_modules or
 * picks an unknown Chrome build by itself, so each is named here. A name that is already set wins.
 */
async function nameRenderTools() {
  const set = (name: string, file: string | null | undefined) => {
    if (file && !process.env[name] && existsSync(file)) process.env[name] = file;
  };
  const configured = process.env.FFMPEG_PATH;
  if (configured) {
    // ffprobe is installed next to ffmpeg. Without one there, Hyperframes looks on the PATH.
    set("HYPERFRAMES_FFMPEG_PATH", configured);
    set("HYPERFRAMES_FFPROBE_PATH", path.join(path.dirname(configured), `ffprobe${path.extname(configured)}`));
  } else {
    try {
      set("HYPERFRAMES_FFMPEG_PATH", require("ffmpeg-static") as string | null);
      set("HYPERFRAMES_FFPROBE_PATH", (require("ffprobe-static") as { path: string }).path);
    } catch {
      // Not installed: the Docker image has ffmpeg and ffprobe on the PATH already.
    }
  }
  if (!process.env.HYPERFRAMES_BROWSER_PATH && !process.env.PRODUCER_HEADLESS_SHELL_PATH) {
    set("PRODUCER_HEADLESS_SHELL_PATH", await puppeteer.executablePath({ headless: "shell" }));
  }
  // "auto" is left to Hyperframes, which also goes without the sandbox where the system refuses it.
  if (env.CHROME_SANDBOX !== "auto") process.env.HYPERFRAMES_CHROME_SANDBOX ??= env.CHROME_SANDBOX === "true" ? "1" : "0";
}

// ── Generating what the spec still lacks ──────────────────────────────────

type Ctx = {
  project: Project;
  creation: Creation;
  brand: BrandProfile;
  spec: CreationSpec;
  format: MediaFormat;
  renderId: string;
  /** The first failure. Nothing more is bought for this render once it is set. */
  failed?: { error: unknown };
};

/** Throws when there is no longer a render to work for: something failed, or the creation was deleted. */
async function stillWanted(ctx: Ctx): Promise<void> {
  if (ctx.failed) throw ctx.failed.error;
  const [row] = await dataDb.select({ id: schema.renders.id }).from(schema.renders).where(eq(schema.renders.id, ctx.renderId)).limit(1);
  if (!row) throw new Error("The creation was deleted while it was rendering");
}

/** Buys (or reuses) one piece of media for this render. */
async function make(ctx: Ctx, request: Omit<GenerateRequest, "projectId" | "userId" | "creationId">): Promise<Asset> {
  await stillWanted(ctx);
  return generateAsset({ ...request, projectId: ctx.project.id, userId: ctx.project.userId, creationId: ctx.creation.id });
}

/** Brand images every picture prompt may lean on: the logo, and a product photo when the scene names one. */
function referencesFor(ctx: Ctx): string[] {
  return [ctx.brand.visual.logoAssetId].filter((id): id is string => Boolean(id));
}

/** The art direction for every picture and clip: the template's look, else the brand's imagery style. */
function styleOf(ctx: Ctx): string {
  const template = ctx.spec.templateId ? getTemplate(ctx.spec.templateId) : undefined;
  return template?.look || ctx.brand.visual.imageryStyle.join(", ");
}

/** Draws each cast member's reference sheet once; every scene they appear in is drawn from it. */
async function fillCast(ctx: Ctx): Promise<void> {
  const style = styleOf(ctx);
  for (const member of ctx.spec.cast) {
    if (member.sheetAssetId) continue;
    const model = imageModelFor(ctx.spec);
    const asset = await make(ctx, {
      target: `cast:${member.id}`,
      kind: "image",
      role: "photo",
      model,
      prompt: `Character reference sheet for ${member.name}: ${member.description}. Full body, facing the camera, then a close-up of the face, on a plain light background. ${style ? `Style: ${style}. ` : ""}No text, no letters, no logos.`,
      options: { aspectRatio: nearestAspectRatio(model, 3, 2) ?? "3:2" },
      name: `Cast: ${member.name}`,
    });
    member.sheetAssetId = asset.id;
  }
}

/** A first frame in the clip's own size. */
function firstFrameSize(resolution: string | undefined, wide: boolean): { width: number; height: number } {
  const [long, short] = resolution === "1080p" || resolution === "2K" ? [1920, 1080] : [1280, 720];
  return wide ? { width: long, height: short } : { width: short, height: long };
}

/** One spoken line in the creation's voice. */
const speak = (ctx: Ctx, sceneId: string, text: string) =>
  make(ctx, {
    target: `scene:${sceneId}:voice`,
    kind: "speech",
    role: "voice",
    prompt: text,
    model: ctx.spec.audio.voice.model ?? speechModelFor(ctx.spec),
    options: ctx.spec.audio.voice.voice ? { voice: ctx.spec.audio.voice.voice } : {},
    name: `Voice: ${text.slice(0, 60)}`,
  });

/** HybridAPI's limit for one lip-synced clip. */
const MAX_SPEECH_MS = 60_000;

/** A photo that says the scene's dialogue: the voice first, then the clip made to fit it. */
async function fillSpeaker(ctx: Ctx, ref: MediaRef, target: string, dialogue: string): Promise<void> {
  const recipe = ref.generate!;
  const photo = recipe.sourceAssetId;
  const words = dialogue.trim();
  if (!photo || !words) throw new Error(photo ? "The presenter has nothing to say. Write their words first." : "Choose a photo for the presenter.");
  if (drawsClipsAsStills(ctx.spec.mediaQuality)) ref.assetId = photo;
  else {
    const voice = await speak(ctx, target.split(":")[1]!, words);
    if (!voice.durationMs || voice.durationMs > MAX_SPEECH_MS) throw new Error("The presenter's words take longer than 60 seconds to say. Shorten them.");
    const clip = await make(ctx, {
      target,
      kind: "video",
      role: "broll",
      model: presenterModelFor(ctx.spec),
      prompt: recipe.prompt,
      options: { resolution: "1080p" },
      referenceAssetIds: [photo],
      // The clip takes the photo's shape, so the photo gets the video's first.
      referenceSize: MEDIA_FORMATS[ctx.format],
      speechAssetId: voice.id,
      name: `Presenter: ${words.slice(0, 60)}`,
      take: recipe.take,
    });
    ref.assetId = clip.id;
    ref.keepAudio = true;
  }
  ref.made = recipe;
  ref.generate = null;
}

async function fillMedia(ctx: Ctx, ref: MediaRef | null, role: "background" | "broll" | "photo", target: string, sceneMs = 6000, dialogue = ""): Promise<void> {
  if (!ref?.generate || ref.assetId) return;
  if (ref.generate.speaks) return fillSpeaker(ctx, ref, target, dialogue);
  const { width, height } = MEDIA_FORMATS[ctx.format];
  const kind = ref.generate.kind;
  const style = styleOf(ctx);
  const cast = ref.generate.castIds
    .map((id) => ctx.spec.cast.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c?.sheetAssetId));
  const castRefs = [...cast.map((c) => c.sheetAssetId!), ...ref.generate.referenceAssetIds].slice(0, 4);
  // A reference sheet has several views side by side; without this the model copies that layout.
  const single = " One single full-frame shot: not a collage, no panels, no split screen, no borders.";
  const castNote = cast.length ? ` Keep ${cast.map((c) => c.name).join(" and ")} exactly as in the reference sheet (same face, body, clothes and colours).${single}` : castRefs.length ? single : "";
  const noText = ref.generate.allowText ? "" : " No text, no letters, no logos.";

  // A clip that starts from a drawn keyframe: draw it first, so the cast and the product look right.
  // A draft goes no further than that picture, and draws one from the clip's words if there is none.
  const draftStill = kind === "video" && drawsClipsAsStills(ctx.spec.mediaQuality);
  const firstFrame = ref.generate.keyframe || (draftStill ? ref.generate.prompt : "");
  let frameId = ref.generate.sourceAssetId;
  if (kind === "video" && !frameId && firstFrame) {
    const imageModel = imageModelFor(ctx.spec);
    const frame = await make(ctx, {
      target: `${target}:keyframe`,
      kind: "image",
      role: "photo",
      model: imageModel,
      prompt: `${firstFrame}${style ? `. Visual style: ${style}` : ""}.${castNote || single}${noText}`,
      options: { aspectRatio: nearestAspectRatio(imageModel, width, height) ?? "1:1" },
      referenceAssetIds: castRefs.length ? castRefs : referencesFor(ctx),
      name: `Keyframe: ${firstFrame.slice(0, 70)}`,
      take: ref.generate.take,
    });
    frameId = frame.id;
    if (ref.generate.keyframe) ref.generate.sourceAssetId = frame.id;
  }
  if (draftStill) {
    ref.assetId = frameId;
    ref.made = ref.generate;
    ref.generate = null;
    return;
  }

  const model = ref.generate.model ?? (kind === "video" ? videoModelFor(ctx.spec) : imageModelFor(ctx.spec, ref.generate.allowText));
  const speech = dialogue.trim() ? ` The person says, clearly and naturally: "${dialogue.trim()}"` : "";
  const sound = kind === "video" ? (ref.keepAudio ? (speech ? "" : " Natural ambient sound only, no speech.") : " No dialogue, no speech.") : "";
  const prompt = kind === "video" ? `${ref.generate.prompt}${style ? `. Visual style: ${style}` : ""}.${speech}${sound}${noText}` : `${ref.generate.prompt}${style ? `. Visual style: ${style}` : ""}.${castNote}${noText}`;
  const clip = kind === "video" ? clipOptions(ctx.spec, model, sceneMs, ref.keepAudio) : undefined;
  const asset = await make(ctx, {
    target,
    kind: kind === "video" ? "video" : "image",
    role: kind === "video" ? "broll" : role,
    model,
    prompt,
    options:
      kind === "video"
        ? {
            aspectRatio: width >= height ? "16:9" : "9:16",
            ...clip,
          }
        : { aspectRatio: nearestAspectRatio(model, width, height) ?? "1:1" },
    referenceAssetIds:
      kind === "video"
        ? ref.generate.sourceAssetId
          ? [ref.generate.sourceAssetId]
          : []
        : castRefs.length
          ? castRefs
          : role !== "background"
            ? referencesFor(ctx)
            : [],
    // A first frame must already have the clip's shape, or the model pads or crops it on its own.
    referenceSize: clip && ref.generate.sourceAssetId ? firstFrameSize(clip.resolution, width >= height) : undefined,
    name: ref.generate.prompt.slice(0, 80),
    take: ref.generate.take,
  });
  ref.assetId = asset.id;
  ref.made = ref.generate;
  ref.generate = null;
}

/**
 * Runs `work` over `items`, at most `limit` at a time. After a failure nothing new is started, and
 * what is already running is waited for: it is being paid for, so its result is kept.
 */
async function eachLimit<T>(ctx: Ctx, items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      while (queue.length && !ctx.failed) {
        try {
          await work(queue.shift()!);
        } catch (error) {
          ctx.failed ??= { error };
        }
      }
    }),
  );
  if (ctx.failed) throw ctx.failed.error;
}

/** Scenes whose pictures, clips or voice lines are made at the same time. AI clips take minutes each. */
const MEDIA_PARALLEL = env.MEDIA_JOB_CONCURRENCY;

/**
 * Generates every picture and clip the spec asks for but does not have yet, and stores the ids in
 * it. Cast sheets come first, since the scenes are drawn from them; then the scenes in parallel.
 */
export async function fillSceneMedia(ctx: Ctx): Promise<void> {
  await fillCast(ctx);
  await eachLimit(ctx, ctx.spec.scenes, MEDIA_PARALLEL, async (scene) => {
    await fillMedia(ctx, scene.media, "photo", `scene:${scene.id}:media`, scene.durationMs, scene.dialogue);
    await fillMedia(ctx, scene.background, "background", `scene:${scene.id}:background`, scene.durationMs, scene.dialogue);
  });
}

/** What the voiceover says in a scene. A presenter's clip has its own voice; in a draft, the still photo needs one. */
const voiceover = (ctx: Ctx, scene: CreationSpec["scenes"][number]) => (!speakerOf(scene) ? scene.narration : drawsClipsAsStills(ctx.spec.mediaQuality) ? scene.dialogue : "").trim();

/** One voice line per scene with narration; their lengths decide the scene timings. */
async function fillVoice(ctx: Ctx): Promise<Map<string, Asset>> {
  const lines = new Map<string, Asset>();
  if (!ctx.spec.audio.voice.enabled) return lines;
  await eachLimit(ctx, ctx.spec.scenes, MEDIA_PARALLEL, async (scene) => {
    const text = voiceover(ctx, scene);
    if (!text) return;
    lines.set(scene.id, await speak(ctx, scene.id, text));
  });
  return lines;
}

async function fillMusic(ctx: Ctx): Promise<Asset | null> {
  const music = ctx.spec.audio.music;
  if (music.assetId) {
    const [asset] = await dataDb
      .select()
      .from(schema.assets)
      .where(and(eq(schema.assets.id, music.assetId), eq(schema.assets.projectId, ctx.project.id)))
      .limit(1);
    return asset ?? null;
  }
  if (!music.prompt.trim()) return null;
  const asset = await make(ctx, {
    target: "music",
    kind: "music",
    role: "music",
    prompt: `${music.prompt}. Instrumental, no vocals.`,
    name: `Music: ${music.prompt.slice(0, 60)}`,
  });
  music.assetId = asset.id;
  return asset;
}

// ── The render folder ─────────────────────────────────────────────────────

/** Every asset id a spec and brand point at. */
function assetIds(spec: CreationSpec, brand: BrandProfile, extra: string[] = []): string[] {
  const ids = new Set<string>(extra);
  if (brand.visual.logoAssetId) ids.add(brand.visual.logoAssetId);
  for (const scene of spec.scenes) {
    if (scene.media?.assetId) ids.add(scene.media.assetId);
    if (scene.background?.assetId) ids.add(scene.background.assetId);
  }
  if (spec.audio.music.assetId) ids.add(spec.audio.music.assetId);
  return [...ids];
}

/** A working folder with the assets copied in, so the page loads them as relative files. */
async function renderFolder(renderId: string, projectId: string, ids: string[]): Promise<{ dir: string; assets: RenderAssets; rows: Map<string, Asset> }> {
  const dir = path.join(mediaRoot(), ".render", renderId);
  await rm(dir, { recursive: true, force: true });
  await mkdir(path.join(dir, "assets"), { recursive: true });
  const rows = ids.length ? await dataDb.select().from(schema.assets).where(inArray(schema.assets.id, ids)) : [];
  const files: RenderAssets["files"] = {};
  const byId = new Map<string, Asset>();
  for (const row of rows) {
    if (row.projectId !== projectId) continue;
    const name = `assets/${row.id}${path.extname(row.path)}`;
    // A file that has gone (deleted by hand, a moved media folder) leaves its scene without that
    // picture rather than failing the whole render.
    const source = await localFile(row);
    if (!source) {
      console.warn(`render ${renderId}: asset ${row.id} has no file (${row.path}); left out`);
      continue;
    }
    await copyFile(source, path.join(dir, name));
    files[row.id] = { path: name, video: row.kind === "video" };
    byId.set(row.id, row);
  }
  return { dir, assets: { files }, rows: byId };
}

// ── Stills ────────────────────────────────────────────────────────────────

/** Renders one scene to PNG and reports how much its text had to shrink to fit. */
async function screenshotScene(dir: string, input: DocumentInput, sceneIndex: number, type: "png" | "jpeg" = "png"): Promise<{ bytes: Buffer; fit: number }> {
  const { width, height } = MEDIA_FORMATS[input.format];
  const file = path.join(dir, `scene-${sceneIndex}.html`);
  await writeFile(file, imageDocument(input, sceneIndex));
  return withPage({ width, height, folder: dir }, async (page) => {
    // Not "network idle": a video backdrop can keep the page busy for minutes. The page's own ready
    // flag covers fonts and images; a video then gets a while to show its first frame.
    await page.goto(pathToFileURL(file).href, { waitUntil: "load", timeout: 120_000 });
    await page.waitForFunction("window.__openpromoReady === true", { timeout: 60_000 });
    await page.waitForFunction("Array.from(document.querySelectorAll('video')).every((v) => v.readyState >= 2)", { timeout: 15_000 }).catch(() => {});
    const fit = Number(await page.$eval(".scene", (el) => el.getAttribute("data-fit") ?? "1"));
    const bytes = Buffer.from(await page.screenshot({ type, ...(type === "jpeg" ? { quality: 90 } : {}) }));
    return { bytes, fit };
  });
}

/** Carousel slides as one PDF, a page per slide (LinkedIn document posts). */
async function slidesPdf(dir: string, format: MediaFormat, slides: string[]): Promise<Buffer> {
  const { width, height } = MEDIA_FORMATS[format];
  const html = `<!doctype html><html><head><style>@page{size:${width}px ${height}px;margin:0}*{margin:0}img{display:block;width:${width}px;height:${height}px;page-break-after:always}</style></head><body>${slides.map((s) => `<img src="${s}">`).join("")}</body></html>`;
  const file = path.join(dir, "slides.html");
  await writeFile(file, html);
  return withPage({ width, height, folder: dir }, async (page) => {
    await page.goto(pathToFileURL(file).href, { waitUntil: "load" });
    return Buffer.from(await page.pdf({ width: `${width}px`, height: `${height}px`, printBackground: true, pageRanges: "" }));
  });
}

// ── The render job ────────────────────────────────────────────────────────

async function progress(renderId: string, value: number) {
  await dataDb.update(schema.renders).set({ progress: Math.max(0, Math.min(100, Math.round(value))) }).where(eq(schema.renders.id, renderId));
}

async function renderStills(ctx: Ctx, render: Render, folder: Awaited<ReturnType<typeof renderFolder>>) {
  const input: DocumentInput = { brand: ctx.brand, spec: ctx.spec, format: render.format, assets: folder.assets };
  const outputs: string[] = [];
  const slideFiles: string[] = [];
  const fits: number[] = [];
  const count = ctx.creation.type === "carousel" ? ctx.spec.scenes.length : 1;
  for (let i = 0; i < count; i++) {
    const { bytes, fit } = await screenshotScene(folder.dir, input, i);
    fits.push(fit);
    const slideName = `slide-${i}.png`;
    await writeFile(path.join(folder.dir, slideName), bytes);
    slideFiles.push(slideName);
    const asset = await saveAsset({
      projectId: ctx.project.id,
      source: "render",
      role: "output",
      name: count > 1 ? `${ctx.creation.title} (${i + 1}/${count})` : ctx.creation.title,
      bytes,
      mime: "image/png",
      creationId: ctx.creation.id,
      meta: { renderId: render.id, format: render.format, scene: ctx.spec.scenes[i]?.id },
    });
    outputs.push(asset.id);
    await progress(render.id, 30 + ((i + 1) / count) * 60);
  }
  if (count > 1) {
    const pdf = await slidesPdf(folder.dir, render.format, slideFiles);
    const asset = await saveAsset({ projectId: ctx.project.id, source: "render", role: "output", name: `${ctx.creation.title} (PDF)`, bytes: pdf, mime: "application/pdf", creationId: ctx.creation.id, meta: { renderId: render.id, format: render.format } });
    outputs.push(asset.id);
  }
  return { outputs, posterAssetId: outputs[0] ?? null, captionsAssetId: null, fits };
}

/** Scene timings: each scene lasts at least as long as its voice line plus a breath. */
export function sceneTimings(durations: number[], voiceMs: Array<number | null>): { starts: number[]; durations: number[] } {
  const starts: number[] = [];
  const out: number[] = [];
  let at = 0;
  durations.forEach((ms, i) => {
    const voice = voiceMs[i];
    const length = Math.max(ms, voice ? voice + 450 : 0);
    starts.push(at);
    out.push(length);
    at += length;
  });
  return { starts, durations: out };
}

/** The camera moves over the pictures that stand in for clips in a draft. Only in the render: the saved spec keeps what the user chose. */
function movingStills(spec: CreationSpec, files: RenderAssets["files"]): CreationSpec {
  const next = structuredClone(spec);
  next.scenes.forEach((scene, i) => {
    for (const ref of [scene.media, scene.background]) {
      if (ref?.made?.kind === "video" && ref.assetId && files[ref.assetId] && !files[ref.assetId]!.video && ref.motion === "none") ref.motion = i % 2 ? "pull-out" : "push-in";
    }
  });
  return next;
}

async function renderVideo(ctx: Ctx, render: Render, voice: Map<string, Asset>, music: Asset | null) {
  await nameRenderTools();
  // Hyperframes allows a page 60 s to load; a reel with a dozen AI clips needs longer on a busy server.
  process.env.PRODUCER_PAGE_NAVIGATION_TIMEOUT_MS ??= "240000";
  process.env.PRODUCER_PLAYER_READY_TIMEOUT_MS ??= "180000";
  const ids = assetIds(ctx.spec, ctx.brand, [...[...voice.values()].map((a) => a.id), ...(music ? [music.id] : [])]);
  const folder = await renderFolder(render.id, ctx.project.id, ids);
  const gsap = require.resolve("gsap/dist/gsap.min.js");
  await copyFile(gsap, path.join(folder.dir, "gsap.min.js"));

  // Clips that keep their own sound (on-camera speech, close-up sound) play it as a track of their
  // own, and the scene lasts as long as the clip.
  const clipAudio = new Map<string, { path: string; durationMs: number }>();
  for (const scene of ctx.spec.scenes) {
    const ref = backdropOf(scene);
    const file = ref?.assetId ? folder.assets.files[ref.assetId] : undefined;
    if (!ref?.keepAudio || !file?.video) continue;
    const audioPath = `clip-audio-${scene.id}.m4a`;
    try {
      await ffmpeg(["-y", ...(await inputArgs(path.join(folder.dir, file.path))), "-vn", "-ac", "2", "-ar", "44100", "-c:a", "aac", "-b:a", "160k", path.join(folder.dir, audioPath)]);
      const durationMs = await mediaDurationMs(path.join(folder.dir, audioPath));
      if (durationMs) clipAudio.set(scene.id, { path: audioPath, durationMs });
    } catch {
      // A clip without an audio stream simply stays silent.
    }
  }

  const timing = sceneTimings(
    ctx.spec.scenes.map((s) => (clipAudio.has(s.id) ? Math.min(s.durationMs, clipAudio.get(s.id)!.durationMs) : s.durationMs)),
    ctx.spec.scenes.map((s) => voice.get(s.id)?.durationMs ?? (clipAudio.has(s.id) ? clipAudio.get(s.id)!.durationMs - 450 : null)),
  );
  const voiceClips: VoiceClip[] = [];
  const spoken: SpokenLine[] = [];
  for (const [i, scene] of ctx.spec.scenes.entries()) {
    const own = clipAudio.get(scene.id);
    if (own) {
      const startMs = timing.starts[i]!;
      voiceClips.push({ path: own.path, startMs, durationMs: Math.min(own.durationMs, timing.durations[i]!) });
      if (scene.dialogue.trim() && ctx.spec.captions !== "none") {
        const voiced = await voicedSpans(path.join(folder.dir, own.path), own.durationMs);
        spoken.push({ text: scene.dialogue, startMs, durationMs: own.durationMs, voiced, emphasis: scene.emphasis });
      }
      continue;
    }
    const line = voice.get(scene.id);
    if (!line?.durationMs) continue;
    // A file that has gone leaves the scene silent, as a missing picture leaves it plain.
    const file = folder.assets.files[line.id]?.path;
    if (!file) continue;
    const startMs = timing.starts[i]! + 150;
    voiceClips.push({ path: file, startMs, durationMs: line.durationMs });
    const voiced = ctx.spec.captions === "none" ? [] : await voicedSpans(path.join(folder.dir, file), line.durationMs);
    spoken.push({ text: voiceover(ctx, scene), startMs, durationMs: line.durationMs, voiced, emphasis: scene.emphasis });
  }
  const captions: CaptionCue[] = ctx.spec.captions === "none" ? [] : captionCues(spoken, captionLimits(captionPreset(ctx.spec.captions, ctx.spec.captionStyle)));

  const musicFile = music ? folder.assets.files[music.id]?.path : undefined;
  const html = videoDocument({
    brand: ctx.brand,
    spec: movingStills(ctx.spec, folder.assets.files),
    format: render.format,
    assets: folder.assets,
    voice: voiceClips,
    music: music?.durationMs && musicFile ? { path: musicFile, durationMs: music.durationMs, volume: ctx.spec.audio.music.volume } : null,
    captions,
    sceneStarts: timing.starts,
    sceneDurations: timing.durations,
  });
  await writeFile(path.join(folder.dir, "index.html"), html);

  const { createRenderJob, executeRenderJob } = await import("@hyperframes/producer");
  const out = path.join(folder.dir, "out.mp4");
  const job = createRenderJob({ fps: 30, quality: render.quality === "draft" ? "draft" : "standard" });
  await executeRenderJob(job, folder.dir, out, (current) => {
    void progress(render.id, 40 + (current.progress ?? 0) * 0.5);
  });

  const video = await saveAsset({
    projectId: ctx.project.id,
    source: "render",
    role: "output",
    name: ctx.creation.title,
    bytes: await readFile(out),
    mime: "video/mp4",
    creationId: ctx.creation.id,
    meta: { renderId: render.id, format: render.format, scenes: timing },
  });
  // The poster is the chosen scene drawn as a still, so thumbnails show a finished frame.
  const posterIndex = Math.max(0, ctx.spec.scenes.findIndex((s) => s.id === ctx.spec.posterSceneId));
  const poster = await screenshotScene(folder.dir, { brand: ctx.brand, spec: ctx.spec, format: render.format, assets: folder.assets }, posterIndex, "jpeg");
  const posterAsset = await saveAsset({ projectId: ctx.project.id, source: "render", role: "poster", name: `${ctx.creation.title} (poster)`, bytes: poster.bytes, mime: "image/jpeg", creationId: ctx.creation.id, meta: { renderId: render.id } });
  let captionsAssetId: string | null = null;
  if (captions.length) {
    const srt = await saveAsset({ projectId: ctx.project.id, source: "render", role: "captions", name: `${ctx.creation.title} (captions)`, bytes: Buffer.from(toSrt(captions)), mime: "application/x-subrip", creationId: ctx.creation.id, meta: { renderId: render.id } });
    captionsAssetId = srt.id;
  }
  await rm(folder.dir, { recursive: true, force: true });
  return { outputs: [video.id], posterAssetId: posterAsset.id, captionsAssetId };
}

/**
 * Chrome and ffmpeg are the heavy part of a render; making the media is mostly waiting on HybridAPI.
 * Renders are taken from the queue several at a time, and only the drawing waits for a slot.
 */
let drawing = 0;
const waitingToDraw: Array<() => void> = [];
async function withDrawSlot<T>(work: () => Promise<T>): Promise<T> {
  if (drawing >= env.RENDER_CONCURRENCY) await new Promise<void>((resolve) => waitingToDraw.push(resolve));
  drawing++;
  try {
    return await work();
  } finally {
    drawing--;
    waitingToDraw.shift()?.();
  }
}

/** The spec changed: an editor that still holds the old one must reload it (see the PUT route). */
const nextRevision = sql`${schema.creations.revision} + 1`;

/**
 * Runs a queued render to the end; failures are recorded on the render and the creation.
 * Answers with the render of the next size, if more were asked for; the caller queues it.
 */
export async function runRender(renderId: string): Promise<string | null> {
  // Claimed in one step, so a render that is in the queue twice (after a restart) runs once.
  const [render] = await dataDb
    .update(schema.renders)
    .set({ status: "running", startedAt: new Date(), progress: 2 })
    .where(and(eq(schema.renders.id, renderId), eq(schema.renders.status, "queued")))
    .returning();
  if (!render) return null;
  const [creation] = await dataDb.select().from(schema.creations).where(eq(schema.creations.id, render.creationId));
  const [project] = creation ? await dataDb.select().from(schema.projects).where(eq(schema.projects.id, creation.projectId)) : [];
  if (!creation || !project?.brand) {
    await dataDb.update(schema.renders).set({ status: "failed", error: "The brand profile is not ready.", finishedAt: new Date() }).where(eq(schema.renders.id, renderId));
    return null;
  }

  await dataDb.update(schema.creations).set({ status: "rendering", error: null }).where(eq(schema.creations.id, creation.id));
  // Set once the saved spec has been read; a failure before that must not touch it.
  let ctx: Ctx | undefined;
  try {
    ctx = { project, creation, brand: project.brand, spec: creationSpec.parse(structuredClone(creation.spec)), format: render.format, renderId };
    await fillSceneMedia(ctx);
    await progress(renderId, 20);
    const isVideo = CREATION_TYPES[creation.type].video;
    const voice = isVideo ? await fillVoice(ctx) : new Map<string, Asset>();
    const music = isVideo ? await fillMusic(ctx) : null;
    // Generated ids go back into the spec, so editing one scene never pays for the others again.
    await dataDb.update(schema.creations).set({ spec: ctx.spec, revision: nextRevision }).where(eq(schema.creations.id, creation.id));
    await progress(renderId, 30);

    const ready = ctx;
    const result = await withDrawSlot<{ outputs: string[]; posterAssetId: string | null; captionsAssetId: string | null }>(async () => {
      await stillWanted(ready);
      if (isVideo) return renderVideo(ready, render, voice, music);
      const folder = await renderFolder(renderId, project.id, assetIds(ready.spec, ready.brand));
      try {
        return await renderStills(ready, render, folder);
      } finally {
        await rm(folder.dir, { recursive: true, force: true });
      }
    });

    // In one step, so nobody can edit or render the creation between two sizes.
    return await dataDb.transaction(async (tx) => {
      await tx
        .update(schema.renders)
        .set({ status: "done", progress: 100, outputAssetIds: result.outputs, posterAssetId: result.posterAssetId, captionsAssetId: result.captionsAssetId, specHash: sql`(select md5(${schema.creations.spec}::text) from ${schema.creations} where ${schema.creations.id} = ${creation.id})`, finishedAt: new Date() })
        .where(eq(schema.renders.id, renderId));
      const [format, ...nextFormats] = render.nextFormats;
      if (!format) {
        await tx.update(schema.creations).set({ status: "done" }).where(eq(schema.creations.id, creation.id));
        return null;
      }
      const [next] = await tx.insert(schema.renders).values({ projectId: project.id, creationId: creation.id, format, nextFormats, quality: render.quality }).returning({ id: schema.renders.id });
      return next!.id;
    });
  } catch (error) {
    const left = render.nextFormats.map((f) => MEDIA_FORMATS[f].label).join(", ");
    const message = `${errorMessage(error)}${left ? ` Not made because of this: ${left}.` : ""}`;
    await dataDb.update(schema.renders).set({ status: "failed", error: message, finishedAt: new Date() }).where(eq(schema.renders.id, renderId));
    await dataDb.update(schema.creations).set({ status: "failed", error: message, ...(ctx ? { spec: ctx.spec, revision: nextRevision } : {}) }).where(eq(schema.creations.id, creation.id));
    await rm(path.join(mediaRoot(), ".render", renderId), { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

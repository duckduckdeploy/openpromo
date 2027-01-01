import { canSilence, clipResolution, DEFAULT_MEDIA_MODELS, DRAFT_IMAGE_MODEL, estimateMediaUsd, mediaModel } from "@openpromo/hybridapi/media-models";
import { type CreationSpec, type MediaQuality, type MediaRef, type Scene, speakerOf } from "./creation";
import { getTemplate } from "./templates";

/** What people choose between when they render. */
export const MEDIA_QUALITY: Record<MediaQuality, { label: string; description: string }> = {
  draft: { label: "Draft", description: "Moving stills in place of AI clips, and cheaper pictures. For checking the script and the pace." },
  standard: { label: "Standard", description: "The best models for the price. Clips in 720p." },
  best: { label: "Best", description: "Top picture and clip models. Clips in 1080p." },
};

const LEVELS: Record<MediaQuality, { image: string; video: string; speech: string; clips: "480p" | "720p" | "1080p" }> = {
  draft: { image: DRAFT_IMAGE_MODEL, video: DEFAULT_MEDIA_MODELS.video, speech: "elevenlabs/eleven-v4-turbo", clips: "720p" },
  standard: { image: DEFAULT_MEDIA_MODELS.image, video: DEFAULT_MEDIA_MODELS.video, speech: DEFAULT_MEDIA_MODELS.speech, clips: "720p" },
  best: { image: "google/nano-banana-3-pro", video: "google/veo-3-fast", speech: DEFAULT_MEDIA_MODELS.speech, clips: "1080p" },
};

/** The model that makes a photo speak. */
export const presenterModelFor = (spec: Chosen): string => (spec.mediaQuality === "best" ? "heygen/heygen-avatar-6" : "heygen/heygen-avatar-6-turbo");

/** About how long words take to say; a little long, so that a price made from it is not too low. */
export const spokenSeconds = (words: string) => Math.max(1, words.trim().length / 13);

/** In a draft, a clip is shown as its first frame with a slow camera move. */
export const drawsClipsAsStills = (quality: MediaQuality) => quality === "draft";

type Chosen = Pick<CreationSpec, "templateId" | "mediaQuality">;

/** The picture model. One that must draw readable lettering always gets the model that can spell. */
export function imageModelFor(spec: Chosen, allowText = false): string {
  if (allowText) return DEFAULT_MEDIA_MODELS.image;
  const template = spec.templateId ? getTemplate(spec.templateId) : undefined;
  return (spec.mediaQuality === "draft" ? undefined : template?.models?.image) ?? LEVELS[spec.mediaQuality].image;
}

/** The clip model: a template's own choice was tested for its look, so it is kept. */
export function videoModelFor(spec: Chosen): string {
  const template = spec.templateId ? getTemplate(spec.templateId) : undefined;
  return template?.models?.video ?? LEVELS[spec.mediaQuality].video;
}

export const speechModelFor = (spec: Chosen): string => LEVELS[spec.mediaQuality].speech;

/** The shortest clip length the model makes that covers the scene. */
export function clipSeconds(model: string, sceneMs: number): number {
  const lengths = mediaModel(model)?.durations ?? [4, 6, 8];
  return lengths.find((s) => s >= sceneMs / 1000) ?? lengths[lengths.length - 1]!;
}

/** What a clip is ordered with. Sound costs extra on most models, so a muted clip is made without it. */
export function clipOptions(spec: Chosen, model: string, sceneMs: number, keepAudio: boolean): { duration: string; resolution?: string; generateAudio?: boolean } {
  const resolution = clipResolution(model, LEVELS[spec.mediaQuality].clips);
  return {
    duration: String(clipSeconds(model, sceneMs)),
    ...(resolution ? { resolution } : {}),
    ...(keepAudio ? { generateAudio: true } : canSilence(model) ? { generateAudio: false } : {}),
  };
}

/** What a picture or clip that is still to be made will cost, its first frame included. */
export function estimateMediaRefUsd(spec: Chosen, scene: Pick<Scene, "durationMs" | "dialogue">, ref: MediaRef | null): number {
  const g = ref?.generate;
  if (!g || ref.assetId) return 0;
  if (g.speaks) {
    // A draft keeps the photo still and only makes the voice.
    const voice = estimateMediaUsd(speechModelFor(spec), scene.dialogue);
    return drawsClipsAsStills(spec.mediaQuality) ? voice : voice + estimateMediaUsd(presenterModelFor(spec), "", { resolution: "1080p", duration: String(spokenSeconds(scene.dialogue)) });
  }
  const image = estimateMediaUsd(g.model && g.kind === "image" ? g.model : imageModelFor(spec, g.allowText), "");
  if (g.kind === "image") return image;
  if (drawsClipsAsStills(spec.mediaQuality)) return g.sourceAssetId ? 0 : image;
  const model = g.model ?? videoModelFor(spec);
  return (g.keyframe && !g.sourceAssetId ? image : 0) + estimateMediaUsd(model, "", clipOptions(spec, model, scene.durationMs, ref.keepAudio));
}

const cents = (usd: number) => Math.round(usd * 100) / 100;

/**
 * What rendering a spec will cost, roughly: pictures, first frames and clips still to make, cast
 * sheets, voice lines and music. Things already made are reused and cost nothing.
 */
export function estimateSpecUsd(spec: CreationSpec): number {
  let usd = spec.cast.filter((c) => !c.sheetAssetId).length * estimateMediaUsd(imageModelFor(spec), "");
  for (const scene of spec.scenes) {
    usd += estimateMediaRefUsd(spec, scene, scene.media) + estimateMediaRefUsd(spec, scene, scene.background);
    if (spec.audio.voice.enabled && scene.narration.trim() && !speakerOf(scene)) usd += estimateMediaUsd(spec.audio.voice.model ?? speechModelFor(spec), scene.narration);
  }
  if (spec.audio.music.prompt.trim() && !spec.audio.music.assetId) usd += estimateMediaUsd(DEFAULT_MEDIA_MODELS.music, "");
  return cents(usd);
}

/**
 * The same creation in another quality: every AI picture, clip and cast sheet is to be made again.
 * The user's own files stay, and so does anything asked for in the same words before, which the
 * renderer finds again without paying.
 */
export function inQuality(spec: CreationSpec, mediaQuality: MediaQuality): CreationSpec {
  if (spec.mediaQuality === mediaQuality) return spec;
  const next = structuredClone(spec);
  next.mediaQuality = mediaQuality;
  for (const member of next.cast) member.sheetAssetId = null;
  for (const scene of next.scenes) {
    for (const ref of [scene.media, scene.background]) {
      const recipe = ref?.generate ?? ref?.made;
      if (!ref || !recipe) continue;
      // A first frame drawn for the clip is drawn again; a picture the user chose to animate is kept.
      ref.generate = { ...recipe, sourceAssetId: recipe.keyframe ? null : recipe.sourceAssetId };
      ref.assetId = null;
    }
  }
  return next;
}

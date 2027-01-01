import { DEFAULT_MEDIA_MODELS, estimateMediaUsd } from "@openpromo/hybridapi/media-models";
import type { CreationType } from "../formats";
import { IMAGE_TEMPLATES } from "./images";
import { REEL_TEMPLATES } from "./reels";
import type { PromoTemplate, RecipeKey, TemplateGroup } from "./types";
import { VIDEO_TEMPLATES } from "./videos";

export * from "./types";

/**
 * The models each recipe uses, chosen from a side-by-side test of 18 image, 17 video and 16 voice
 * models on the same prompts (October 2026; private notes). Prices are typical, per unit:
 * images per picture, video per second, speech per 1,000 characters.
 */
export const RECIPES: Record<
  RecipeKey,
  { label: string; image?: string; video?: string; speech?: string; music?: string; note: string }
> = {
  layout: { label: "Brand design", image: "openai/gpt-image-2", speech: "elevenlabs/eleven-v4", music: "google/lyria-3-clip", note: "Pictures are optional; text is set in the brand's fonts." },
  "ai-photo": { label: "AI photo", image: "openai/gpt-image-2", note: "The product photo is passed as a reference so it stays the real product." },
  "ai-poster": { label: "AI-designed poster", image: "openai/gpt-image-2", note: "Lettering is read back by a vision model and the picture is redone if a word is wrong." },
  "cast-story": {
    label: "Animated cast",
    image: "openai/gpt-image-2",
    video: "google/veo-3-lite",
    speech: "elevenlabs/eleven-v4",
    music: "google/lyria-3-clip",
    note: "One cast sheet, then every keyframe is drawn from it, so characters stay the same.",
  },
  "on-camera": {
    label: "On camera",
    image: "openai/gpt-image-2",
    video: "google/veo-3-lite",
    music: "google/lyria-3-clip",
    note: "Speech and lip-sync come from the video model; the person is fixed by a first frame.",
  },
  broll: { label: "AI footage", image: "openai/gpt-image-2", video: "google/veo-3-lite", speech: "elevenlabs/eleven-v4", music: "google/lyria-3-clip", note: "Clips start from a keyframe so the product looks right." },
  "stills-motion": { label: "Illustrations in motion", image: "openai/gpt-image-2", speech: "elevenlabs/eleven-v4", music: "google/lyria-3-clip", note: "Camera moves are rendered locally, so only pictures and voice are paid for." },
  "motion-text": { label: "Motion type", speech: "elevenlabs/eleven-v4", music: "google/lyria-3-clip", note: "No pictures needed." },
  screens: { label: "Real screens", speech: "elevenlabs/eleven-v4", music: "google/lyria-3-clip", note: "Uses screenshots taken when the site was read." },
};

export const TEMPLATES: PromoTemplate[] = [...IMAGE_TEMPLATES, ...REEL_TEMPLATES, ...VIDEO_TEMPLATES];

export const TEMPLATE_IDS = TEMPLATES.map((t) => t.id);

export function getTemplate(id: string): PromoTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id);
}

export function templatesFor(type: CreationType, group?: TemplateGroup): PromoTemplate[] {
  return TEMPLATES.filter((t) => t.type === type && (!group || t.group === group));
}
export * from "./previews";

/**
 * A rough price for one output of a template, for the gallery. Writing adds a few cents; renders
 * of the same spec reuse what was already made.
 */
export function estimateTemplateUsd(t: PromoTemplate): number {
  const recipe = RECIPES[t.recipe];
  const image = estimateMediaUsd(t.models?.image ?? recipe.image ?? DEFAULT_MEDIA_MODELS.image, "");
  const cast = t.cast === "mascot" || t.cast === "characters" || t.cast === "presenter" || t.cast === "customer" ? 1 : 0;
  const scenes = t.type === "image" ? 1 : t.type === "carousel" ? 6 : Math.max(3, Math.round(((t.duration?.[0] ?? 20) + (t.duration?.[1] ?? 30)) / 2 / 5));
  const writing = 0.04;
  if (t.type === "image" || t.type === "carousel") {
    const pictures = t.recipe === "layout" ? (t.look ? 1 : 0) : scenes;
    return round(writing + (pictures + cast) * image);
  }
  const seconds = ((t.duration?.[0] ?? 20) + (t.duration?.[1] ?? 30)) / 2;
  const sound = (t.narration === "voiceover" ? 0.05 : 0) + (t.music ? 0.08 : 0);
  switch (t.recipe) {
    case "cast-story":
    case "on-camera":
    case "broll": {
      // On-camera speech is the clip's own sound; other clips are made without any.
      const generateAudio = t.recipe === "on-camera" || (t.narration === "none" && !t.music);
      const perSecond = estimateMediaUsd(t.models?.video ?? recipe.video ?? DEFAULT_MEDIA_MODELS.video, "", { duration: "1", resolution: "720p", generateAudio });
      // Clips come in 4, 6 or 8 second lengths, so a little more is made than is shown.
      return round(writing + seconds * 1.25 * perSecond + (scenes + cast) * image + sound);
    }
    case "stills-motion":
      return round(writing + (scenes + cast) * image + sound);
    default:
      return round(writing + (t.look ? scenes * image : 0) + sound);
  }
}

const round = (usd: number) => (usd < 1 ? Math.ceil(usd * 20) / 20 : Math.ceil(usd * 2) / 2);

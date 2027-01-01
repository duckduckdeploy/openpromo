import { mediaModel } from "@openpromo/hybridapi/media-models";
import { describe, expect, it } from "vitest";
import { clipOptions, creationSpec, estimateSpecUsd, estimateTemplateUsd, imageModelFor, inQuality, MEDIA_QUALITY_KEYS, speechModelFor, TEMPLATES, videoModelFor } from "./index";

const recipe = { prompt: "Steam rises", model: null, sourceAssetId: null, keyframe: "A loaf on a board", castIds: [], referenceAssetIds: [], allowText: false, speaks: false, take: 0 };
const reel = (over: Record<string, unknown> = {}) =>
  creationSpec.parse({
    cast: [{ id: "c1", name: "Ada", description: "A baker" }],
    audio: { voice: { enabled: false }, music: { prompt: "" } },
    scenes: [{ id: "a", layout: "full", text: {}, durationMs: 4000, media: { generate: { kind: "video", ...recipe } } }],
    ...over,
  });

describe("media quality", () => {
  it("uses only models the client knows and can price", () => {
    for (const mediaQuality of MEDIA_QUALITY_KEYS)
      for (const templateId of [null, ...TEMPLATES.map((t) => t.id)]) {
        const chosen = { templateId, mediaQuality };
        for (const id of [imageModelFor(chosen), videoModelFor(chosen), speechModelFor(chosen)]) expect(mediaModel(id), id).toBeDefined();
      }
  });

  it("keeps lettering on the model that can spell", () => {
    expect(imageModelFor({ templateId: null, mediaQuality: "draft" }, true)).toBe("openai/gpt-image-2");
  });

  it("does not pay for sound nobody hears", () => {
    expect(clipOptions({ templateId: null, mediaQuality: "standard" }, "google/veo-3-lite", 3500, false)).toEqual({ duration: "4", resolution: "720p", generateAudio: false });
    expect(clipOptions({ templateId: null, mediaQuality: "standard" }, "google/veo-3-lite", 3500, true)).toEqual({ duration: "4", resolution: "720p", generateAudio: true });
    // Grok has no such setting.
    expect(clipOptions({ templateId: null, mediaQuality: "best" }, "x-ai/grok-imagine-video-1.5", 3500, false)).toEqual({ duration: "4", resolution: "1080p" });
  });

  it("prices a draft in cents and best above standard", () => {
    const [draft, standard, best] = MEDIA_QUALITY_KEYS.map((q) => estimateSpecUsd(reel({ mediaQuality: q })));
    expect(draft).toBe(0.08); // the cast sheet and one still
    expect(standard).toBe(0.34); // two pictures and four silent seconds
    expect(best).toBeGreaterThan(standard!);
    for (const t of TEMPLATES) expect(estimateTemplateUsd(t)).toBeGreaterThan(0);
  });

  it("makes AI media again in another quality and leaves the user's own files alone", () => {
    const spec = reel();
    spec.cast[0]!.sheetAssetId = "sheet";
    spec.scenes[0]!.media = { ...spec.scenes[0]!.media!, assetId: "clip", generate: null, made: { kind: "video", ...recipe, sourceAssetId: "frame" } };
    spec.scenes[0]!.background = { ...spec.scenes[0]!.media!, assetId: "upload", made: null };
    expect(inQuality(spec, "standard")).toBe(spec);
    const best = inQuality(spec, "best");
    expect(best.cast[0]!.sheetAssetId).toBeNull();
    expect(best.scenes[0]!.media).toMatchObject({ assetId: null, generate: { kind: "video", sourceAssetId: null } });
    expect(best.scenes[0]!.background).toMatchObject({ assetId: "upload", generate: null });
    // A picture the user chose to animate is still the one animated.
    spec.scenes[0]!.media.made = { kind: "video", ...recipe, keyframe: null, sourceAssetId: "chosen" };
    expect(inQuality(spec, "best").scenes[0]!.media!.generate!.sourceAssetId).toBe("chosen");
    expect(spec.mediaQuality).toBe("standard");
  });
});

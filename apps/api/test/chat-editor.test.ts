import { brandProfile, creationSpec } from "@openpromo/shared";
import { describe, expect, it, vi } from "vitest";
import type { HybridApi } from "@openpromo/hybridapi";
import * as ai from "../src/lib/ai";
import { backfillRecipes, chatEdit } from "../src/services/chat-editor";

describe("chatEdit", () => {
  const blank = { kind: "scene", target: "s1", primary: "", accent: "", description: "", headline: "", eyebrow: "", body: "", stat: "", bullets: "", background: "", cta: "", narration: "", dialogue: "", visual: "", motion: "", voice: "", musicPrompt: "", captionPreset: "" };
  const run = async (edit: Partial<typeof blank>, media: object | null) => {
    const spy = vi.spyOn(ai, "chatJson").mockResolvedValueOnce({ data: { reply: "Done.", edits: [{ ...blank, ...edit }] }, costUsd: 0.01 } as never);
    const spec = creationSpec.parse({ scenes: [{ id: "s1", layout: "full", text: {}, media }] });
    const result = await chatEdit({} as HybridApi, { brand: brandProfile.parse({ identity: { name: "Acme", tagline: "", description: "", url: "https://acme.example" }, audience: {}, positioning: { points: [], ctas: [] }, voice: {}, visual: { colors: { background: "#ffffff", text: "#111111", primary: "#c2410c", onPrimary: "#ffffff", accent: "#1d4ed8", muted: "#777777" }, fonts: { heading: { family: "Inter", google: true }, body: { family: "Inter", google: true } } } }), spec, message: "x", history: [] });
    spy.mockRestore();
    return result;
  };

  it("does not claim to have redrawn the user's own picture", async () => {
    const { changes, reply, spec, estimateUsd } = await run({ visual: "a cat", dialogue: "Hello" }, { assetId: "uploaded" });
    expect(changes).toEqual([]);
    expect(reply).toContain("could not redo the picture in s1");
    expect(spec.scenes[0]!.media!.assetId).toBe("uploaded");
    expect(estimateUsd).toBe(0);
  });

  it("changes every kind of scene text, and prices a new backdrop", async () => {
    const { changes, spec, estimateUsd } = await run({ stat: "$36", bullets: "One\nTwo", eyebrow: "New", background: "a sunlit bakery" }, null);
    expect(changes).toEqual(["s1: text, backdrop"]);
    expect(spec.scenes[0]!.text).toMatchObject({ stat: "$36", bullets: ["One", "Two"], eyebrow: "New" });
    expect(spec.scenes[0]!.background!.generate).toMatchObject({ kind: "image", prompt: "a sunlit bakery" });
    expect(estimateUsd).toBe(0.05);
  });
});

describe("backfillRecipes", () => {
  it("rebuilds a scene's recipe from the media job log, without the renderer's additions", () => {
    const spec = creationSpec.parse({
      cast: [{ id: "c1", name: "Poppy", description: "A clay groomer", sheetAssetId: "sheet" }],
      scenes: [
        { id: "s1", layout: "full", text: {}, media: { assetId: "clip-1" } },
        { id: "s2", layout: "full", text: {}, media: { assetId: "clip-2", made: { kind: "image", prompt: "kept" } } },
      ],
    });
    backfillRecipes(spec, [
      { target: "scene:s1:media", kind: "video", model: "google/veo-3-lite", prompt: "She waves at the dog. Visual style: claymation. No dialogue, no speech.", assetId: "clip-1", params: { references: ["frame-1"] } },
      {
        target: "scene:s1:media:keyframe",
        kind: "image",
        model: "openai/gpt-image-2",
        prompt: "Poppy kneels by a muddy dog. Visual style: claymation. Keep Poppy exactly as in the reference sheet (same face). One single full-frame shot: not a collage. No text, no letters, no logos.",
        assetId: "frame-1",
        params: {},
      },
    ]);
    expect(spec.scenes[0]!.media!.made).toMatchObject({ kind: "video", prompt: "She waves at the dog", keyframe: "Poppy kneels by a muddy dog", sourceAssetId: "frame-1", castIds: ["c1"], model: "google/veo-3-lite" });
    expect(spec.scenes[1]!.media!.made!.prompt).toBe("kept");
  });

  it("leaves scenes alone when the job made a different asset", () => {
    const spec = creationSpec.parse({ scenes: [{ id: "s1", layout: "full", text: {}, media: { assetId: "uploaded" } }] });
    backfillRecipes(spec, [{ target: "scene:s1:media", kind: "image", model: "m", prompt: "p", assetId: "other", params: {} }]);
    expect(spec.scenes[0]!.media!.made).toBeNull();
  });
});

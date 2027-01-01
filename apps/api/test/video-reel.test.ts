import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dataDb, schema } from "../src/db";
import { brandedProject, runQueued } from "./branded";
import { harness } from "./harness";

describe("a reel, drawn for real", () => {
  it("renders a reel with generated backdrop, voiceover, music and captions", { timeout: 300_000 }, async () => {
    const { api, project } = await brandedProject();
    const reel = await api.ok("POST", `/projects/${project.id}/creations`, { type: "reel", brief: "Morning bread reel" });
    expect(reel.format).toBe("story");
    // Keep it short and ask for one generated backdrop.
    const spec = structuredClone(reel.spec);
    spec.scenes = spec.scenes.slice(0, 2).map((s: any, i: number) => ({ ...s, layout: "statement", durationMs: 1500, narration: i === 0 ? "Bread baked before six." : "Order for pickup today.", background: null, media: null }));
    spec.scenes[0].background = { assetId: null, generate: { kind: "image", prompt: "warm bakery counter at dawn", model: null }, fit: "cover", focus: null };
    spec.scenes[1].text.cta = "Order for pickup";
    await api.ok("PUT", `/creations/${reel.id}`, { spec });

    const render = await api.ok("POST", `/creations/${reel.id}/renders`, { quality: "draft" });
    await runQueued("render.run");
    const done = await api.ok("GET", `/renders/${render.id}`);
    expect(done.status, done.error).toBe("done");
    const [video] = await dataDb.select().from(schema.assets).where(eq(schema.assets.id, done.outputAssetIds[0]));
    expect(video).toMatchObject({ mime: "video/mp4", width: 1080, height: 1920 });
    expect(video!.durationMs).toBeGreaterThan(2500);
    expect(done.posterAssetId).toBeTruthy();
    expect(done.captionsAssetId).toBeTruthy();

    // Generated pieces went back into the spec, so rendering again pays for nothing new.
    const after = await api.ok("GET", `/creations/${reel.id}`);
    expect(after.spec.scenes[0].background.assetId).toBeTruthy();
    expect(after.spec.audio.music.assetId).toBeTruthy();
    const queued = harness.fake.requests.filter((r) => r.path === "/v1/media/queue").length;
    await api.ok("POST", `/creations/${reel.id}/renders`, { quality: "draft" });
    await runQueued("render.run");
    expect(harness.fake.requests.filter((r) => r.path === "/v1/media/queue").length).toBe(queued);
  });

  it("animates a picture into a clip, sending it as the clip's first frame", { timeout: 300_000 }, async () => {
    const { api, project } = await brandedProject();
    const { saveAsset } = await import("../src/lib/media-store");
    const sharp = (await import("sharp")).default;
    const photo = await saveAsset({
      projectId: project.id,
      source: "upload",
      role: "photo",
      name: "Counter",
      bytes: await sharp({ create: { width: 1200, height: 900, channels: 3, background: "#c2410c" } }).png().toBuffer(),
      mime: "image/png",
    });
    const reel = await api.ok("POST", `/projects/${project.id}/creations`, { type: "reel", brief: "Counter" });
    const spec = structuredClone(reel.spec);
    spec.scenes = [{ ...spec.scenes[0], layout: "statement", durationMs: 1500, narration: "", text: { ...spec.scenes[0].text, cta: "Order" }, media: null }];
    spec.scenes[0].background = { assetId: null, generate: { kind: "video", prompt: "gentle push-in", model: null, sourceAssetId: photo.id }, fit: "cover", focus: null };
    spec.audio.voice.enabled = false;
    spec.audio.music.prompt = "";
    await api.ok("PUT", `/creations/${reel.id}`, { spec });

    await api.ok("POST", `/creations/${reel.id}/renders`, { quality: "draft" });
    await runQueued("render.run");
    const submit = harness.fake.requests.filter((r) => r.path === "/v1/media/queue").at(-1)!;
    expect(submit.body).toMatchObject({ model: "google/veo-3-lite", options: { aspectRatio: "9:16", duration: "4" } });
    const frame = await sharp(Buffer.from(submit.body.imageData.base64, "base64")).metadata();
    expect([frame.width, frame.height]).toEqual([720, 1280]);

    const after = await api.ok("GET", `/creations/${reel.id}`);
    expect(after.renders[0].status, after.renders[0].error).toBe("done");
    const [clip] = await dataDb.select().from(schema.assets).where(eq(schema.assets.id, after.spec.scenes[0].background.assetId));
    expect(clip).toMatchObject({ kind: "video", role: "broll", source: "generated" });
  });
});

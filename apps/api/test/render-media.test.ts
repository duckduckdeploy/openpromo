import { writeFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi, onTestFinished } from "vitest";
import { dataDb, schema } from "../src/db";
import * as mediaStore from "../src/lib/media-store";
import { brandedProject, pictureCarousel, runQueued, submits } from "./branded";
import { harness } from "./harness";

describe("rendering with AI pictures and clips", () => {
  it("drafts a video from stills, then makes the clips in another quality and reuses them", { timeout: 60_000 }, async () => {
    const { api, project } = await brandedProject();
    const reel = await api.ok("POST", `/projects/${project.id}/creations`, { type: "reel", brief: "Bread", allowGenerated: false });
    const spec = structuredClone(reel.spec);
    spec.audio = { voice: { ...spec.audio.voice, enabled: false }, music: { ...spec.audio.music, prompt: "", assetId: null } };
    const clip = (prompt: string, keyframe: string | null) => ({ assetId: null, generate: { kind: "video", prompt, keyframe, model: null } });
    spec.scenes = ["A loaf on a board", null].map((keyframe, i) => ({ ...spec.scenes[0], id: `s${i + 1}`, layout: "full", durationMs: 1000, narration: "", background: null, media: clip(`${reel.id} steam rises ${i}`, keyframe) }));
    await api.ok("PUT", `/creations/${reel.id}`, { spec });
    // Which media is bought is what matters here; the drawing is tested in video-*.test.ts.
    vi.doMock("@hyperframes/producer", () => ({ createRenderJob: () => ({}), executeRenderJob: (_job: unknown, _dir: string, out: string) => writeFile(out, "video") }));
    onTestFinished(() => vi.doUnmock("@hyperframes/producer"));
    const render = async (mediaQuality?: string) => {
      const from = harness.fake.requests.length;
      await api.ok("POST", `/creations/${reel.id}/renders`, { quality: "draft", mediaQuality });
      await runQueued("render.run");
      const after = await api.ok("GET", `/creations/${reel.id}`);
      expect(after.renders[0].status, after.renders[0].error).toBe("done");
      const bought = harness.fake.requests.slice(from).filter((r) => r.path === "/v1/media/queue").map((r) => r.body as { model: string; options: Record<string, unknown> });
      const kinds = await Promise.all(after.spec.scenes.map(async (s: any) => (await dataDb.select().from(schema.assets).where(eq(schema.assets.id, s.media.assetId)))[0]!.kind));
      return { bought, kinds, spec: after.spec };
    };

    const draft = await render("draft");
    expect(draft.kinds).toEqual(["image", "image"]);
    expect(draft.bought.map((b) => b.model)).toEqual(Array(2).fill("black-forest-labs/flux.2-klein-4b"));
    expect(draft.spec).toMatchObject({ mediaQuality: "draft", scenes: [{ media: { motion: "none", made: { kind: "video" } } }, { media: { made: { kind: "video", sourceAssetId: null } } }] });

    const standard = await render("standard");
    expect(standard.kinds).toEqual(["video", "video"]);
    const clips = standard.bought.filter((b) => b.model === "google/veo-3-lite");
    expect(clips).toHaveLength(2);
    for (const c of clips) expect(c.options).toMatchObject({ resolution: "720p", generateAudio: false });

    // Going back and forth pays for nothing twice, and leaving it out keeps the last one.
    expect((await render("draft")).bought).toEqual([]);
    expect((await render()).spec.mediaQuality).toBe("draft");
    const again = await render("standard");
    expect(again.bought).toEqual([]);
    expect(again.kinds).toEqual(["video", "video"]);
  });

  it("buys nothing more once a render has failed, and keeps what it already paid for", { timeout: 60_000 }, async () => {
    const { api, id } = await pictureCarousel(10);
    const before = submits();
    harness.fake.failures.set("/v1/media/queue", [{ status: 400, code: "VALIDATION_ERROR" }]);
    await api.ok("POST", `/creations/${id}/renders`, {});
    await expect(runQueued("render.run")).rejects.toBeTruthy();
    const bought = submits() - before;
    expect(bought).toBeLessThanOrEqual(4); // the ones already under way
    const after = await api.ok("GET", `/creations/${id}`);
    expect(after.status).toBe("failed");
    expect(after.spec.scenes.filter((s: any) => s.background.assetId)).toHaveLength(bought - 1);
  });

  it("collects a paid picture it could not save, instead of buying it again", { timeout: 60_000 }, async () => {
    const { api, id, userId } = await pictureCarousel(1);
    const before = submits();
    const spy = vi.spyOn(mediaStore, "saveAsset").mockRejectedValueOnce(new Error("disk full"));
    await api.ok("POST", `/creations/${id}/renders`, {});
    await expect(runQueued("render.run")).rejects.toThrow("disk full");
    spy.mockRestore();
    await api.ok("POST", `/creations/${id}/renders`, {});
    await runQueued("render.run");
    expect((await api.ok("GET", `/creations/${id}`)).status).toBe("done");
    expect(submits() - before).toBe(1);
    const jobs = await dataDb.select().from(schema.mediaJobs).where(eq(schema.mediaJobs.creationId, id));
    expect(jobs).toMatchObject([{ status: "done", costUsd: 0.04 }]);
    const { data } = (await api.get("/usage")).body;
    expect(data.recent.filter((r: any) => r.endpoint === "/v1/media/status" && r.costUsd > 0), userId).toHaveLength(1);
  });
});

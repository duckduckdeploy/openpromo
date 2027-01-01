import { writeFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { dataDb, schema } from "../src/db";
import { saveAsset } from "../src/lib/media-store";
import { translateSpec } from "../src/services/translate";
import { brandedProject, runQueued } from "./branded";
import { harness } from "./harness";

const SCRIPT = "We bake every loaf before six in the morning, so it is still warm when you walk in.";
const photoOf = async (projectId: string) =>
  saveAsset({ projectId, source: "upload", role: "photo", name: "Ana", bytes: await sharp({ create: { width: 400, height: 300, channels: 3, background: "#ccaa88" } }).jpeg().toBuffer(), mime: "image/jpeg" });
const queue = () => harness.fake.requests.filter((r) => r.path === "/v1/media/queue").map((r) => r.body as any);

/** The drawing is tested in video-*.test.ts; here it is what gets bought. */
function withoutDrawing() {
  vi.doMock("@hyperframes/producer", () => ({ createRenderJob: () => ({}), executeRenderJob: (_job: unknown, _dir: string, out: string) => writeFile(out, "video") }));
  onTestFinished(() => vi.doUnmock("@hyperframes/producer"));
}

describe("talking presenter", () => {
  it("only lets a photo speak once someone confirmed the person agreed", async () => {
    const { api, project, userId } = await brandedProject();
    const photo = await photoOf(project.id);
    const url = `/projects/${project.id}/presenter`;
    const ask = { assetId: photo.id, script: SCRIPT };
    for (const consent of [undefined, false, "true"]) expect((await api.post(url, { ...ask, consent })).status).toBe(400);
    const other = await brandedProject();
    expect((await other.api.post(`/projects/${other.project.id}/presenter`, { ...ask, consent: true })).status).toBe(404);

    // The same through the editor, without the confirmation, is refused when it is rendered, before anything is paid.
    const reel = await api.ok("POST", `/projects/${project.id}/creations`, { type: "reel", brief: "Bread", allowGenerated: false });
    const speaking = { ...reel.spec, scenes: [{ ...reel.spec.scenes[0], layout: "full", dialogue: SCRIPT, media: { generate: { kind: "video", prompt: "Nods", speaks: true, sourceAssetId: photo.id } } }] };
    await api.ok("PUT", `/creations/${reel.id}`, { spec: speaking });
    const bought = queue().length;
    const refused = await api.post(`/creations/${reel.id}/renders`, {});
    expect([refused.status, refused.body.error?.message]).toEqual([400, expect.stringContaining("Nobody confirmed")]);
    expect(queue()).toHaveLength(bought);

    const made = await api.ok("POST", url, { ...ask, consent: true, voice: "alice" });
    expect(made).toMatchObject({ type: "reel", format: "story", status: "ready", spec: { audio: { voice: { voice: "alice" } }, scenes: [{ dialogue: SCRIPT, media: { generate: { speaks: true, sourceAssetId: photo.id } } }, { layout: "cta" }] } });
    expect(made.checks).toEqual([]);
    expect((await api.get(`/creations/${made.id}/preview`)).status).toBe(200);
    const [row] = await dataDb.select().from(schema.assets).where(eq(schema.assets.id, photo.id));
    expect(row!.meta.speakingConsent).toMatchObject({ by: userId });
  });

  it("drafts with a still, then buys the voice and a clip of its length once, for about the price shown", { timeout: 60_000 }, async () => {
    withoutDrawing();
    const { api, project } = await brandedProject();
    const photo = await photoOf(project.id);
    const made = await api.ok("POST", `/projects/${project.id}/presenter`, { assetId: photo.id, script: SCRIPT, consent: true });
    const render = async (mediaQuality?: string) => {
      const from = queue().length;
      await api.ok("POST", `/creations/${made.id}/renders`, { quality: "draft", mediaQuality });
      await runQueued("render.run");
      const after = await api.ok("GET", `/creations/${made.id}`);
      expect(after.renders[0].status, after.renders[0].error).toBe("done");
      return { bought: queue().slice(from), after };
    };
    const draft = await render("draft");
    expect(draft.bought).toMatchObject([{ model: "elevenlabs/eleven-v4-turbo", prompt: SCRIPT }]);
    expect(draft.after.spec.scenes[0].media).toMatchObject({ assetId: photo.id, generate: null, made: { speaks: true } });

    const final = await render("standard");
    expect(final.bought.map((b) => b.model)).toEqual(["elevenlabs/eleven-v4", "heygen/heygen-avatar-6-turbo"]);
    const clip = final.bought[1];
    expect(clip.options).toEqual({ resolution: "1080p" });
    expect(clip.audioData.mimeType).toBe("audio/wav");
    // The photo was wide; the clip takes its shape, so it is sent in the video's.
    expect(await sharp(Buffer.from(clip.imageData.base64, "base64")).metadata()).toMatchObject({ width: 1080, height: 1920 });
    const [asset] = await dataDb.select().from(schema.assets).where(eq(schema.assets.id, final.after.spec.scenes[0].media.assetId));
    expect(asset).toMatchObject({ kind: "video", model: "heygen/heygen-avatar-6-turbo" });
    expect(made.estimateUsd).toBeGreaterThanOrEqual(asset!.costUsd);
    expect(made.estimateUsd).toBeLessThan(asset!.costUsd * 1.4);
    expect(final.after.renders[0].captionsAssetId).toBeTruthy();
    expect((await render()).bought).toEqual([]);

    // Other words, sent without asking for a new clip, still get one. Earlier words find the old clip.
    const { spec } = (await api.ok("GET", `/creations/${made.id}`)) as { spec: any };
    const say = async (dialogue: string) => {
      const now = (await api.ok("GET", `/creations/${made.id}`)).spec;
      now.scenes[0].dialogue = dialogue;
      return (await api.ok("PUT", `/creations/${made.id}`, { spec: now })).spec.scenes[0].media;
    };
    expect(await say("Our bread is warm at six. Come by.")).toMatchObject({ assetId: null, generate: { speaks: true, sourceAssetId: photo.id } });
    expect((await render()).bought).toHaveLength(2);
    await say(SCRIPT);
    expect((await render()).bought).toEqual([]);
    expect((await api.ok("GET", `/creations/${made.id}`)).spec.scenes[0].media.assetId).toBe(spec.scenes[0].media.assetId);
  });

  it("speaks the new language in a translated copy", async () => {
    const { api, project } = await brandedProject();
    const photo = await photoOf(project.id);
    const made = await api.ok("POST", `/projects/${project.id}/presenter`, { assetId: photo.id, script: SCRIPT, consent: true });
    const spec = structuredClone(made.spec);
    spec.scenes[0].media = { ...spec.scenes[0].media, assetId: photo.id, made: spec.scenes[0].media.generate, generate: null };
    const parts = [
      { id: "title", text: "Hola" },
      { id: "s1.dialogue", text: "Horneamos cada pan antes de las seis." },
      { id: "s2.headline", text: "Pan" },
      { id: "s2.cta", text: "Pide" },
    ];
    const hybrid = { ai: { chat: async () => ({ data: { costUsd: 0, message: { content: JSON.stringify({ parts, emphasis: [] }) } } }) } };
    const { spec: spanish } = await translateSpec(hybrid as never, { spec, title: "Hi", caption: "", language: "es", brandName: "Crumb", tone: "warm" });
    expect(spanish.scenes[0]).toMatchObject({ dialogue: "Horneamos cada pan antes de las seis.", media: { assetId: null, generate: { speaks: true, sourceAssetId: photo.id } } });
  });
});

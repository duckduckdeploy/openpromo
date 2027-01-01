import { brandProfile } from "@openpromo/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { dataDb, schema } from "../src/db";
import * as mediaStore from "../src/lib/media-store";
import * as chatEditor from "../src/services/chat-editor";
import { getApp, readyUser } from "./client";
import { harness } from "./harness";

const log = { info: () => {}, warn: () => {}, error: () => {} };

const BRAND = brandProfile.parse({
  identity: { name: "Crumb & Co", tagline: "Sourdough baked before sunrise", description: "A sourdough bakery in Austin.", url: "https://crumbandco.example" },
  audience: {},
  positioning: {
    points: [
      { id: "p1", title: "Baked before 6am", detail: "Every loaf is baked before 6am.", kind: "benefit", source: { quote: "baked before 6am, every day", url: "https://crumbandco.example/" } },
      { id: "p2", title: "Bread subscription", detail: "A loaf a week for $36 a month.", kind: "offer", source: null },
    ],
    ctas: ["Order for pickup"],
  },
  voice: { sampleLines: ["Bread worth waking up for."] },
  visual: {
    colors: { background: "#fffaf3", text: "#2b1d12", primary: "#c2410c", onPrimary: "#ffffff", accent: "#1d4ed8", muted: "#7c6a5a" },
    fonts: { heading: { family: "Fraunces", google: true }, body: { family: "Work Sans", google: true } },
  },
});

/** A user with a project whose brand profile is ready (no website read needed). */
async function brandedProject() {
  const user = await readyUser();
  await dataDb.update(schema.projects).set({ brand: BRAND, brandStatus: "ready" }).where(eq(schema.projects.id, user.project.id));
  return user;
}

async function runQueued(name: string) {
  if (!harness.jobs.has(name)) await import(name === "render.run" ? "../src/jobs/render" : "../src/jobs/brand");
  const job = [...harness.enqueued].reverse().find((j) => j.name === name)!;
  await harness.jobs.get(name)!(job.data, log);
}

describe("ideas and creations", () => {
  it("refuses to write before the brand profile is ready", async () => {
    const { api, project } = await readyUser();
    const res = await api.post(`/projects/${project.id}/ideas`, { count: 3 });
    expect(res.status).toBe(409);
  });

  it("writes ideas and turns one into an image, with checks and a live preview", async () => {
    const { api, project } = await brandedProject();
    const ideas = await api.ok<{ id: string; title: string; status: string }[]>("POST", `/projects/${project.id}/ideas`, { count: 2 });
    expect(ideas.length).toBe(2);
    expect((await api.ok<unknown[]>("GET", `/projects/${project.id}/ideas`)).length).toBe(2);

    const creation = await api.ok("POST", `/projects/${project.id}/creations`, { type: "image", ideaId: ideas[0]!.id });
    expect(creation).toMatchObject({ type: "image", format: "square", status: "ready" });
    expect(creation.spec.scenes).toHaveLength(1);
    expect((await api.ok<{ status: string }[]>("GET", `/projects/${project.id}/ideas`)).find((i: any) => i.id === ideas[0]!.id)?.status).toBe("used");

    // Edits are validated and checked again: hype words and invented figures are flagged.
    const spec = structuredClone(creation.spec);
    spec.scenes[0].layout = "statement";
    spec.scenes[0].text.headline = "Revolutionize breakfast: 50% off";
    const edited = await api.ok("PUT", `/creations/${creation.id}`, { spec });
    const ids = edited.checks.map((c: { id: string }) => c.id);
    expect(ids).toContain("generic-phrase");
    expect(ids).toContain("figure-unverified");

    const app = await getApp();
    // Signed out, the preview is refused like any other route.
    expect((await app.inject({ method: "GET", url: `/api/creations/${creation.id}/preview` })).statusCode).toBe(401);
    const html = await api.request("GET", `/api/creations/${creation.id}/preview?scene=0`);
    expect(html.status).toBe(200);
    expect(html.body.raw).toContain("Revolutionize breakfast");
    expect(html.headers["content-security-policy"]).toContain("default-src 'none'");
  });

  it("renders several sizes one after the other and pays for the pictures once", { timeout: 120_000 }, async () => {
    const { api, project } = await brandedProject();
    const image = await api.ok("POST", `/projects/${project.id}/creations`, { type: "image", brief: "Bread", allowGenerated: false });
    const spec = structuredClone(image.spec);
    spec.scenes[0].background = { assetId: null, generate: { kind: "image", prompt: `${image.id} a warm oven`, model: null } };
    await api.ok("PUT", `/creations/${image.id}`, { spec });
    for (const body of [{ formats: [] }, { formats: ["tv"] }, { format: "square", formats: ["story"] }]) expect((await api.post(`/creations/${image.id}/renders`, body)).status).toBe(400);

    const from = harness.fake.requests.length;
    const first = await api.ok("POST", `/creations/${image.id}/renders`, { formats: ["square", "story", "square", "link"] });
    expect(first).toMatchObject({ format: "square", nextFormats: ["story", "link"] });
    await runQueued("render.run");
    // Between two sizes the creation is still rendering, so it cannot be edited or rendered.
    const between = await api.ok("GET", `/creations/${image.id}`);
    expect(between).toMatchObject({ status: "rendering", renders: [{ format: "story", status: "queued" }, { format: "square", status: "done" }] });
    expect((await api.post(`/creations/${image.id}/renders`, {})).status).toBe(409);
    await runQueued("render.run");
    await runQueued("render.run");

    const after = await api.ok("GET", `/creations/${image.id}`);
    expect(after.status).toBe("done");
    expect(after.renders.map((r: any) => [r.format, r.status])).toEqual([["link", "done"], ["story", "done"], ["square", "done"]]);
    const sizes = await Promise.all(after.renders.map(async (r: any) => (await dataDb.select().from(schema.assets).where(eq(schema.assets.id, r.outputAssetIds[0])))[0]!));
    expect(sizes.map((a) => [a.width, a.height])).toEqual([[1200, 628], [1080, 1920], [1080, 1080]]);
    expect(harness.fake.requests.slice(from).filter((r) => r.path === "/v1/media/queue")).toHaveLength(1);
  });

  it("stops at a size that fails and says which were not made", { timeout: 60_000 }, async () => {
    const { api, project } = await brandedProject();
    const image = await api.ok("POST", `/projects/${project.id}/creations`, { type: "image", brief: "Bread", allowGenerated: false });
    await api.ok("POST", `/creations/${image.id}/renders`, { formats: ["square", "story"] });
    await dataDb.update(schema.creations).set({ spec: { scenes: "broken" } as never }).where(eq(schema.creations.id, image.id));
    await expect(runQueued("render.run")).rejects.toThrow();
    const rows = await dataDb.select().from(schema.renders).where(eq(schema.renders.creationId, image.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "failed", error: expect.stringContaining("Not made because of this: Story / reel.") });
  });

  it("gives a creation the day its idea was planned for", async () => {
    const { api, project } = await brandedProject();
    const [idea] = await api.ok("POST", `/projects/${project.id}/ideas`, { count: 1 });
    await api.ok("PATCH", `/ideas/${idea.id}`, { plannedFor: "2027-01-12" });
    const creation = await api.ok("POST", `/projects/${project.id}/creations`, { type: idea.type, ideaId: idea.id });
    expect(creation.plannedFor).toBe("2027-01-12");
    const planned = await api.ok("GET", `/projects/${project.id}/calendar?from=2027-01-01&to=2027-01-31`);
    expect(planned).toMatchObject([{ kind: "creation", id: creation.id, channel: idea.channel }]);
  });

  it("renders an image to PNG and a carousel to PNG slides plus a PDF", { timeout: 120_000 }, async () => {
    const { api, project } = await brandedProject();
    const image = await api.ok("POST", `/projects/${project.id}/creations`, { type: "image", format: "portrait", brief: "Morning bread", allowGenerated: false });
    const render = await api.ok("POST", `/creations/${image.id}/renders`, {});
    expect(render.status).toBe("queued");
    expect((await api.post(`/creations/${image.id}/renders`, {})).status).toBe(409);
    await runQueued("render.run");
    const done = await api.ok("GET", `/renders/${render.id}`);
    expect(done).toMatchObject({ status: "done", progress: 100 });
    const [png] = await dataDb.select().from(schema.assets).where(eq(schema.assets.id, done.outputAssetIds[0]));
    expect(png).toMatchObject({ mime: "image/png", width: 1080, height: 1350, role: "output" });
    const file = await api.request("GET", `/api/assets/${png!.id}/file`);
    expect(file.status).toBe(200);
    expect(file.headers["content-type"]).toBe("image/png");

    const carousel = await api.ok("POST", `/projects/${project.id}/creations`, { type: "carousel", brief: "Why our bread", allowGenerated: false });
    const slides = await api.ok("POST", `/creations/${carousel.id}/renders`, {});
    await runQueued("render.run");
    const finished = await api.ok("GET", `/renders/${slides.id}`);
    const outputs = await dataDb.select().from(schema.assets).where(eq(schema.assets.creationId, carousel.id));
    expect(finished.outputAssetIds).toHaveLength(carousel.spec.scenes.length + 1);
    expect(outputs.filter((a) => a.mime === "image/png")).toHaveLength(carousel.spec.scenes.length);
    expect(outputs.find((a) => a.mime === "application/pdf")).toBeTruthy();
  });

  it("refuses to render while a check reports an error", async () => {
    const { api, project } = await brandedProject();
    const image = await api.ok("POST", `/projects/${project.id}/creations`, { type: "image", brief: "x", allowGenerated: false });
    const spec = structuredClone(image.spec);
    spec.scenes[0].layout = "screenshot";
    spec.scenes[0].media = null;
    await api.ok("PUT", `/creations/${image.id}`, { spec });
    const res = await api.post(`/creations/${image.id}/renders`, {});
    expect(res.status).toBe(400);
    expect(res.body.error?.message).toMatch(/no picture/);
  });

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

  it("lists the template gallery without an account", async () => {
    const app = await getApp();
    const res = await app.inject({ method: "GET", url: "/api/templates" });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as { templates: Array<{ id: string; estimateUsd: number; previews: unknown[] }>; groups: Record<string, unknown> };
    expect(data.templates.length).toBeGreaterThan(40);
    expect(data.templates.every((t) => t.estimateUsd > 0 && Array.isArray(t.previews))).toBe(true);
    expect(Object.keys(data.groups)).toContain("characters");
  });

  it("writes from a template, renders it with a cast and shows what is being made", { timeout: 300_000 }, async () => {
    const { api, project } = await brandedProject();
    // A template of another type is refused.
    expect((await api.request("POST", `/api/projects/${project.id}/creations`, { type: "image", templateId: "mascot-skit" })).status).toBe(400);

    // No brief needed: the template and the brand are enough.
    const creation = await api.ok("POST", `/projects/${project.id}/creations`, { type: "reel", templateId: "mascot-skit" });
    expect(creation.spec.templateId).toBe("mascot-skit");
    expect(creation.spec.cast.length).toBeGreaterThan(0);
    const scene = creation.spec.scenes[0];
    expect(scene.layout).toBe("full");
    expect(scene.media.generate).toMatchObject({ kind: "video" });
    expect(scene.media.generate.keyframe).toBeTruthy();

    const render = await api.ok("POST", `/creations/${creation.id}/renders`, { format: "story", quality: "draft" });
    await runQueued("render.run");
    const after = await api.ok("GET", `/creations/${creation.id}`);
    expect(after.renders.find((r: { id: string }) => r.id === render.id).status, after.renders[0].error).toBe("done");
    // The cast sheet is drawn first and passed to every keyframe; each made clip keeps its recipe.
    expect(after.spec.cast[0].sheetAssetId).toBeTruthy();
    expect(after.spec.scenes[0].media.made).toMatchObject({ kind: "video" });
    const keyframeJob = harness.fake.requests.find((r) => r.path === "/v1/media/queue" && String((r.body as { prompt?: string }).prompt).includes("reference sheet"));
    expect(keyframeJob, "a keyframe drawn from the cast sheet").toBeTruthy();

    const production = await api.ok<{ items: Array<{ target: string; status: string }> }>("GET", `/creations/${creation.id}/production`);
    expect(production.items.some((i) => i.target === "cast:c1" && i.status === "done")).toBe(true);
    expect(production.items.some((i) => i.target?.endsWith(":keyframe"))).toBe(true);

    // A chat message is turned into edits and saved; the reply comes back with the changes.
    const chat = await api.ok<{ reply: string; changes: string[]; creation: { id: string } }>("POST", `/creations/${creation.id}/chat`, { message: "Make the colours warmer" });
    expect(chat.reply).toBeTruthy();
    expect(Array.isArray(chat.changes)).toBe(true);
    expect(chat.creation.id).toBe(creation.id);
  });

  it("drafts a video from stills, then makes the clips in another quality and reuses them", { timeout: 300_000 }, async () => {
    const { api, project } = await brandedProject();
    const reel = await api.ok("POST", `/projects/${project.id}/creations`, { type: "reel", brief: "Bread", allowGenerated: false });
    const spec = structuredClone(reel.spec);
    spec.audio = { voice: { ...spec.audio.voice, enabled: false }, music: { ...spec.audio.music, prompt: "", assetId: null } };
    const clip = (prompt: string, keyframe: string | null) => ({ assetId: null, generate: { kind: "video", prompt, keyframe, model: null } });
    spec.scenes = ["A loaf on a board", null].map((keyframe, i) => ({ ...spec.scenes[0], id: `s${i + 1}`, layout: "full", durationMs: 1000, narration: "", background: null, media: clip(`${reel.id} steam rises ${i}`, keyframe) }));
    await api.ok("PUT", `/creations/${reel.id}`, { spec });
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

  /** A carousel whose slides each need an AI backdrop. */
  async function pictureCarousel(slides: number) {
    const user = await brandedProject();
    const carousel = await user.api.ok("POST", `/projects/${user.project.id}/creations`, { type: "carousel", brief: "Bread", allowGenerated: false });
    const spec = structuredClone(carousel.spec);
    spec.scenes = Array.from({ length: slides }, (_, i) => ({
      ...spec.scenes[0], id: `s${i + 1}`, layout: "statement", text: { ...spec.scenes[0].text, headline: `Slide ${i + 1}` }, media: null,
      background: { assetId: null, generate: { kind: "image", prompt: `${carousel.id} backdrop ${i + 1}`, model: null } },
    }));
    await user.api.ok("PUT", `/creations/${carousel.id}`, { spec });
    return { ...user, id: carousel.id as string };
  }
  const submits = () => harness.fake.requests.filter((r) => r.path === "/v1/media/queue").length;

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

  it("makes a different picture from the same words when another take is asked for", { timeout: 60_000 }, async () => {
    const { api, id } = await pictureCarousel(1);
    const render = async () => {
      await api.ok("POST", `/creations/${id}/renders`, {});
      await runQueued("render.run");
      return (await api.ok("GET", `/creations/${id}`)).spec;
    };
    const before = submits();
    const spec = await render();
    const first = spec.scenes[0].background;
    // The same take again costs nothing; the next one is a new picture, and the old one is kept.
    const again = async (take: number) => {
      spec.scenes[0].background = { ...first, assetId: null, generate: { ...first.made, take } };
      await api.ok("PUT", `/creations/${id}`, { spec });
      return (await render()).scenes[0].background;
    };
    expect((await again(0)).assetId).toBe(first.assetId);
    expect(submits() - before).toBe(1);
    const other = await again(1);
    expect(other).toMatchObject({ generate: null, made: { prompt: first.made.prompt, take: 1 } });
    expect(other.assetId).not.toBe(first.assetId);
    expect(submits() - before).toBe(2);
    expect((await api.request("GET", `/api/assets/${first.assetId}/file`)).status).toBe(200);
  });

  it("makes a picture that two scenes share once", { timeout: 60_000 }, async () => {
    const { api, id } = await pictureCarousel(2);
    const { spec } = await api.ok("GET", `/creations/${id}`);
    spec.scenes[1].background = structuredClone(spec.scenes[0].background);
    await api.ok("PUT", `/creations/${id}`, { spec });
    const before = submits();
    await api.ok("POST", `/creations/${id}/renders`, {});
    await runQueued("render.run");
    expect(submits() - before).toBe(1);
  });

  it("stops when the creation is deleted, and runs a render that is queued twice once", { timeout: 60_000 }, async () => {
    const gone = await pictureCarousel(1);
    await gone.api.ok("POST", `/creations/${gone.id}/renders`, {});
    const before = submits();
    await gone.api.ok("DELETE", `/creations/${gone.id}`);
    await runQueued("render.run");
    expect(submits()).toBe(before);

    const twice = await pictureCarousel(1);
    await twice.api.ok("POST", `/creations/${twice.id}/renders`, {});
    await Promise.all([runQueued("render.run"), runQueued("render.run")]);
    const { renders } = await twice.api.ok("GET", `/creations/${twice.id}`);
    expect(renders).toMatchObject([{ status: "done" }]);
    // The database itself allows one active render per creation.
    const row = { projectId: twice.project.id, creationId: twice.id, format: "square" as const };
    await dataDb.insert(schema.renders).values(row);
    await expect(dataDb.insert(schema.renders).values(row)).rejects.toBeTruthy();
  });

  it("refuses an edit made from an old copy, and colours or ids that are not plain values", async () => {
    const { api, project } = await brandedProject();
    const creation = await api.ok("POST", `/projects/${project.id}/creations`, { type: "image", brief: "Morning bread", allowGenerated: false });
    const put = (body: object) => api.put(`/creations/${creation.id}`, body);
    expect((await put({ title: "First", revision: creation.revision })).body.data).toMatchObject({ title: "First", revision: creation.revision + 1 });
    expect(await put({ title: "Second", revision: creation.revision })).toMatchObject({ status: 409, body: { error: { code: "out_of_date" } } });

    expect((await put({ spec: { ...creation.spec, colors: { accent: "</style><script>alert(1)</script>" } } })).status).toBe(400);
    expect((await put({ spec: { ...creation.spec, scenes: [{ ...creation.spec.scenes[0], id: "../../evil" }] } })).status).toBe(400);
    // The preview's policy is in the page itself and names our one script, never "any inline script".
    const html = (await api.request("GET", `/api/creations/${creation.id}/preview`)).body.raw as string;
    expect(html).toMatch(/http-equiv="Content-Security-Policy" content="[^"]*script-src (&#39;|')sha256-/);
    expect((await api.patch(`/projects/${project.id}`, {})).status).toBe(400);
  });

  it("refuses chat edits during a render, and marks a finished creation as edited after one", async () => {
    const { api, project } = await brandedProject();
    const creation = await api.ok("POST", `/projects/${project.id}/creations`, { type: "image", brief: "Morning bread", allowGenerated: false });
    const setStatus = (status: "rendering" | "done") => dataDb.update(schema.creations).set({ status }).where(eq(schema.creations.id, creation.id));
    const chat = () => api.post(`/creations/${creation.id}/chat`, { message: "Make the colours warmer" });

    await setStatus("rendering");
    const asked = harness.fake.requests.length;
    expect((await chat()).status).toBe(409);
    expect(harness.fake.requests.length).toBe(asked); // refused before the paid call

    const statusAfter = async (changes: string[]) => {
      await setStatus("done");
      const real = chatEditor.chatEdit;
      const spy = vi.spyOn(chatEditor, "chatEdit").mockImplementationOnce(async (...args) => ({ ...(await real(...args)), changes }));
      expect((await chat()).status).toBe(200);
      spy.mockRestore();
      return (await api.ok("GET", `/creations/${creation.id}`)).status;
    };
    expect(await statusAfter(["Warmer colours"])).toBe("ready");
    expect(await statusAfter([])).toBe("done"); // a question changes nothing
  });

  it("does not save a chat edit when a render starts while the model is answering", async () => {
    const { api, project } = await brandedProject();
    const creation = await api.ok("POST", `/projects/${project.id}/creations`, { type: "image", brief: "Morning bread", allowGenerated: false });
    const real = chatEditor.chatEdit;
    const spy = vi.spyOn(chatEditor, "chatEdit").mockImplementationOnce(async (...args) => {
      const result = await real(...args);
      await dataDb.update(schema.creations).set({ status: "rendering" }).where(eq(schema.creations.id, creation.id));
      result.spec.scenes[0]!.text.headline = "Lost edit";
      return result;
    });
    expect((await api.post(`/creations/${creation.id}/chat`, { message: "Change the headline" })).status).toBe(409);
    spy.mockRestore();
    const after = await api.ok("GET", `/creations/${creation.id}`);
    expect(after.status).toBe("rendering");
    expect(after.spec.scenes[0].text.headline).toBe(creation.spec.scenes[0].text.headline);
  });
});

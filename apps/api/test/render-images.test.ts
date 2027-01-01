import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dataDb, schema } from "../src/db";
import { brandedProject, runQueued } from "./branded";
import { harness } from "./harness";

describe("rendering images and slides", () => {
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
});

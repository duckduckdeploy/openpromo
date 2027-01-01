import { creationSpec } from "@openpromo/shared";
import { describe, expect, it } from "vitest";
import { dataDb, schema } from "../src/db";
import { brandedProject } from "./branded";
import { readyUser } from "./client";
import { harness } from "./harness";

const made = (over: object = {}) => ({ kind: "video", prompt: "A baker talks", ...over });

async function reel(projectId: string) {
  const [asset] = await dataDb.insert(schema.assets).values({ projectId, kind: "video", role: "broll", source: "generated", name: "clip", mime: "video/mp4", path: "x.mp4", bytes: 1 } as typeof schema.assets.$inferInsert).returning();
  const spec = creationSpec.parse({
    scenes: [
      { id: "s1", layout: "statement", text: { headline: "Bread for $36 a month" }, narration: "Fresh bread, every week.", emphasis: ["bread"], durationMs: 1000 },
      { id: "s2", layout: "full", text: {}, dialogue: "I bake before six.", media: { assetId: asset!.id, made: made({ allowText: true }), keepAudio: true }, durationMs: 4000 },
    ],
    audio: { voice: { model: "microsoft/mai-voice-2.1-flash", voice: "x", assetId: asset!.id }, music: { assetId: asset!.id } },
  });
  const [row] = await dataDb.insert(schema.creations).values({ projectId, type: "reel", title: "Bread", format: "story", spec, caption: "Order now #bread", status: "done", plannedFor: "2027-02-02" }).returning();
  return { row: row!, asset: asset! };
}

describe("another language", () => {
  it("makes a translated copy that reuses everything but the voice", async () => {
    const { api, project } = await brandedProject();
    const { row, asset } = await reel(project.id);
    const from = harness.fake.requests.length;
    const copy = await api.ok("POST", `/creations/${row.id}/translate`, { language: "es" });
    expect(harness.fake.requests.slice(from).map((r) => r.path)).toEqual(["/v1/ai/chat"]);

    expect(copy).toMatchObject({ title: "¡Bread (Spanish)", caption: "¡Order now #bread", status: "ready", format: "story", plannedFor: null });
    expect(copy.id).not.toBe(row.id);
    const [first, second] = copy.spec.scenes;
    expect(first).toMatchObject({ text: { headline: "¡Bread for $36 a month", body: "" }, narration: "¡Fresh bread, every week.", emphasis: [] });
    expect(first.durationMs).toBeGreaterThan(1000);
    expect(second).toMatchObject({ dialogue: "¡I bake before six.", durationMs: 4000, media: { assetId: asset.id } });
    expect(copy.spec).toMatchObject({ language: "es", audio: { voice: { model: null, voice: null, assetId: null }, music: { assetId: asset.id } } });
    expect(copy.notes).toEqual([expect.stringContaining("scene 2 has words drawn"), expect.stringContaining("scene 2 still speaks the first language, with Spanish captions")]);

    const original = await api.ok("GET", `/creations/${row.id}`);
    expect(original.spec.scenes[0].text.headline).toBe("Bread for $36 a month");
    expect(original.status).toBe("done");
    const preview = await api.request("GET", `/api/creations/${copy.id}/preview?scene=0`);
    expect(JSON.stringify(preview.body)).toMatch(/<html lang=\\?"es/);
  });

  it("checks figures by their digits, and refuses a language it does not know or a stranger", async () => {
    const { api, project } = await brandedProject();
    const { row } = await reel(project.id);
    const copy = await api.ok("POST", `/creations/${row.id}/translate`, { language: "de" });
    const withPrice = async (headline: string) => {
      const spec = structuredClone(copy.spec);
      spec.scenes[0].text.headline = headline;
      const fresh = await api.ok("PUT", `/creations/${copy.id}`, { spec });
      return fresh.checks.filter((c: { id: string }) => c.id === "figure-unverified").length;
    };
    expect(await withPrice("Brot für $36,00")).toBe(0);
    expect(await withPrice("Brot für $36")).toBe(0);
    expect(await withPrice("Brot für $35")).toBe(1);
    expect((await api.post(`/creations/${row.id}/translate`, { language: "xx" })).status).toBe(400);
    expect((await (await readyUser()).api.post(`/creations/${row.id}/translate`, { language: "es" })).status).toBe(404);
  });

  it("saves nothing when a part is missing", async () => {
    const { api, project } = await brandedProject();
    const { row } = await reel(project.id);
    harness.fake.failures.set("/v1/ai/chat", [{ status: 500, code: "INTERNAL_ERROR" }]);
    expect((await api.post(`/creations/${row.id}/translate`, { language: "fr" })).status).toBeGreaterThanOrEqual(500);
    expect(await api.ok("GET", `/projects/${project.id}/creations`)).toHaveLength(1);
  });
});

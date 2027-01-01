import { describe, expect, it } from "vitest";
import { dataDb, schema } from "../src/db";
import { pictureCarousel, runQueued, submits } from "./branded";

describe("pictures made once, or again on request", () => {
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
});

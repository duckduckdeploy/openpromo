import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { creationSpec } from "@openpromo/shared";
import { dataDb, schema } from "../src/db";
import { type Client, readyUser } from "./client";

const spec = creationSpec.parse({ scenes: [{ id: "s1", layout: "hero", text: { headline: "Bread" } }] });

async function posts() {
  const user = await readyUser();
  const projectId = user.project.id;
  const [creation] = await dataDb.insert(schema.creations).values({ projectId, type: "image", title: "Loaf", format: "square", spec, status: "done" }).returning();
  const [idea] = await dataDb.insert(schema.ideas).values({ projectId, type: "reel", channel: "instagram", goal: "proof", title: "Steam", hook: "Hear that?" }).returning();
  return { ...user, projectId, creation: creation!, idea: idea! };
}
const january = (api: Client, projectId: string) => api.ok<Array<Record<string, any>>>("GET", `/projects/${projectId}/calendar?from=2027-01-01&to=2027-01-31`);

describe("the content calendar", () => {
  it("lists planned creations and open ideas by day, with the last finished picture", async () => {
    const { api, projectId, creation, idea } = await posts();
    expect(await january(api, projectId)).toEqual([]);
    await api.ok("PATCH", `/creations/${creation.id}`, { plannedFor: "2027-01-20" });
    await api.ok("PATCH", `/ideas/${idea.id}`, { plannedFor: "2027-01-05" });
    const poster = crypto.randomUUID();
    await dataDb.insert(schema.renders).values([
      { projectId, creationId: creation.id, format: "square", status: "done", outputAssetIds: [poster], createdAt: new Date(Date.now() - 1000) },
      { projectId, creationId: creation.id, format: "square", status: "failed" },
      { projectId, creationId: creation.id, format: "x_header", status: "done", outputAssetIds: [crypto.randomUUID()] },
    ]);
    expect(await january(api, projectId)).toMatchObject([
      { kind: "idea", id: idea.id, channel: "instagram", plannedFor: "2027-01-05" },
      { kind: "creation", id: creation.id, status: "done", posterAssetId: poster, plannedFor: "2027-01-20" },
    ]);
    // An idea that was made or archived is no longer a post to come.
    await api.ok("PATCH", `/ideas/${idea.id}`, { status: "archived" });
    await api.ok("PATCH", `/creations/${creation.id}`, { plannedFor: null });
    expect(await january(api, projectId)).toEqual([]);
  });

  it("moves a post without counting it as an edit", async () => {
    const { api, creation } = await posts();
    await dataDb.update(schema.creations).set({ status: "rendering" }).where(eq(schema.creations.id, creation.id));
    const before = await api.ok("GET", `/creations/${creation.id}`);
    const moved = await api.ok("PATCH", `/creations/${creation.id}`, { plannedFor: "2027-02-28" });
    expect(moved).toMatchObject({ plannedFor: "2027-02-28", revision: before.revision, status: "rendering", updatedAt: before.updatedAt });
  });

  it("refuses days that do not exist, backwards or endless ranges, and other people's posts", async () => {
    const { api, projectId, creation, idea } = await posts();
    for (const plannedFor of ["2027-02-30", "tomorrow", "2027-1-5"]) {
      expect((await api.patch(`/creations/${creation.id}`, { plannedFor })).status, plannedFor).toBe(400);
      expect((await api.patch(`/ideas/${idea.id}`, { plannedFor })).status, plannedFor).toBe(400);
    }
    expect((await api.get(`/projects/${projectId}/calendar?from=2027-01-31&to=2027-01-01`)).status).toBe(400);
    expect((await api.get(`/projects/${projectId}/calendar?from=2020-01-01&to=2027-01-01`)).status).toBe(400);
    const other = await readyUser();
    expect((await other.api.patch(`/creations/${creation.id}`, { plannedFor: "2027-01-01" })).status).toBe(404);
    expect((await other.api.get(`/projects/${projectId}/calendar?from=2027-01-01&to=2027-01-02`)).status).toBe(404);
  });
});

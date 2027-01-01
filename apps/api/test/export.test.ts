import { creationSpec } from "@openpromo/shared";
import { eq } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { dataDb, schema } from "../src/db";
import { saveAsset } from "../src/lib/media-store";
import { csvCell, safeName } from "../src/services/export";
import { getApp, readyUser } from "./client";

const spec = (headline: string) => creationSpec.parse({ scenes: [{ id: "s1", layout: "hero", text: { headline } }] });
const JANUARY = "from=2027-01-01&to=2027-01-31";

async function rendered(projectId: string, over: Partial<typeof schema.creations.$inferInsert> = {}) {
  const [creation] = await dataDb
    .insert(schema.creations)
    .values({ projectId, type: "image", title: "Loaf", format: "square", spec: spec("Bread"), status: "done", caption: "Fresh, \"warm\"\nand here", plannedFor: "2027-01-06", ...over })
    .returning();
  const { specHash } = (await dataDb.query.creations.findFirst({ where: eq(schema.creations.id, creation!.id), extras: (c, { sql }) => ({ specHash: sql<string>`md5(${c.spec}::text)`.as("h") }) }))!;
  const add = async (format: "square" | "story", bytes: string, ago = 0) => {
    const asset = await saveAsset({ projectId, source: "render", role: "output", name: "x", bytes: Buffer.from(bytes), mime: "video/mp4", creationId: creation!.id });
    await dataDb.insert(schema.renders).values({ projectId, creationId: creation!.id, format, status: "done", outputAssetIds: [asset.id], specHash, createdAt: new Date(Date.now() - ago) });
  };
  return { creation: creation!, add };
}

async function download(path: string, cookie?: string) {
  const res = await (await getApp()).inject({ method: "GET", url: path, headers: cookie ? { cookie } : {} });
  const files = res.statusCode === 200 ? Object.fromEntries(Object.entries(unzipSync(res.rawPayload)).map(([name, data]) => [name, strFromU8(data)])) : {};
  return { status: res.statusCode, headers: res.headers, files };
}

describe("the export pack", () => {
  it("names files by date and title, newest of each size, with captions and a list", async () => {
    const { api, cookie, project } = await readyUser();
    const a = await rendered(project.id);
    await a.add("square", "old", 5000);
    await a.add("square", "new");
    await a.add("story", "tall");
    await (await rendered(project.id, { title: "Loaf", caption: "=1+1" })).add("square", "second");
    await rendered(project.id, { title: "Later: a/b?", plannedFor: "2027-01-09", status: "ready" });
    await (await rendered(project.id, { title: "Another month", plannedFor: "2027-02-01" })).add("square", "feb");

    const pack = await download(`/api/projects/${project.id}/export.zip?${JANUARY}`, cookie);
    expect(pack.status).toBe(200);
    expect(pack.headers["content-disposition"]).toContain("2027-01-01 to 2027-01-31.zip");
    expect(pack.files).toMatchObject({
      "2027-01-06 Loaf/square.mp4": "new",
      "2027-01-06 Loaf/story.mp4": "tall",
      "2027-01-06 Loaf/caption.txt": 'Fresh, "warm"\nand here',
      "2027-01-06 Loaf (2)/square.mp4": "second",
      "2027-01-06 Loaf (2)/caption.txt": "=1+1",
    });
    expect(Object.keys(pack.files)).toHaveLength(6);
    const csv = pack.files["posts.csv"]!;
    expect(csv).toContain('2027-01-06,ready,Loaf,Image,,"Fresh, ""warm""\nand here","2027-01-06 Loaf/square.mp4\n2027-01-06 Loaf/story.mp4",\r\n');
    expect(csv).toContain('," =1+1",');
    expect(csv).toContain("2027-01-09,not rendered,Later: a/b?,");

    const one = await download(`/api/creations/${a.creation.id}/export.zip`, cookie);
    expect(Object.keys(one.files).sort()).toEqual(["2027-01-06 Loaf/caption.txt", "2027-01-06 Loaf/square.mp4", "2027-01-06 Loaf/story.mp4", "posts.csv"]);
    expect((await api.get(`/projects/${project.id}/export?${JANUARY}`)).body.data!.posts).toHaveLength(3);
  });

  it("leaves out files made before the last change, and says so", async () => {
    const { api, cookie, project } = await readyUser();
    const { creation, add } = await rendered(project.id);
    await add("square", "old");
    const list = () => api.ok("GET", `/projects/${project.id}/export?${JANUARY}`);
    // A new caption or day does not touch the picture.
    await api.ok("PUT", `/creations/${creation.id}`, { caption: "Better words" });
    expect((await list()).posts).toMatchObject([{ state: "ready", files: ["2027-01-06 Loaf/square.mp4"] }]);
    await api.ok("PUT", `/creations/${creation.id}`, { spec: spec("Cake") });
    expect(await list()).toMatchObject({ url: null, posts: [{ state: "changed after rendering", files: [] }] });
    expect((await download(`/api/projects/${project.id}/export.zip?${JANUARY}`, cookie)).status).toBe(400);
  });

  it("opens with its signed link only, for those days and that project", async () => {
    const { api, project } = await readyUser();
    await (await rendered(project.id)).add("square", "new");
    const { url } = await api.ok("GET", `/projects/${project.id}/export?${JANUARY}`);
    const link = new URL(url);
    expect((await download(link.pathname + link.search)).files["2027-01-06 Loaf/square.mp4"]).toBe("new");
    expect((await download(link.pathname + link.search.replace("2027-01-31", "2027-03-31"))).status).toBe(401);
    expect((await download(`/api/projects/${project.id}/export.zip?${JANUARY}`)).status).toBe(401);
    const other = await readyUser();
    expect((await download(`/api/projects/${project.id}/export.zip?${JANUARY}`, other.cookie)).status).toBe(404);
    expect((await download(`/api/projects/${other.project.id}/export.zip${link.search}`)).status).toBe(401);
  });

  it("makes names and cells that are safe to open", () => {
    expect(safeName(' ../a\\b: "c"?\n. ')).toBe(".. a b c");
    expect(safeName("???")).toBe("Post");
    expect(safeName("Pão de queijo 🧀")).toBe("Pão de queijo 🧀");
    expect(csvCell("@bakery")).toBe('" @bakery"');
    expect(csvCell("plain")).toBe("plain");
  });
});

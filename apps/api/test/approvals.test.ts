import { creationSpec } from "@openpromo/shared";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { dataDb, schema } from "../src/db";
import { saveAsset } from "../src/lib/media-store";
import { getApp, readyUser } from "./client";

const spec = (headline: string) => creationSpec.parse({ scenes: [{ id: "s1", layout: "hero", text: { headline } }] });

async function posts() {
  const user = await readyUser();
  const projectId = user.project.id;
  const make = async (title: string, done = true) => {
    const [creation] = await dataDb.insert(schema.creations).values({ projectId, type: "image", title, format: "square", spec: spec(title), caption: "Warm", status: done ? "done" : "ready", plannedFor: "2027-01-06" }).returning();
    if (done) {
      const asset = await saveAsset({ projectId, source: "render", role: "output", name: "x", bytes: Buffer.from(title), mime: "video/mp4", creationId: creation!.id });
      await dataDb.insert(schema.renders).values({ projectId, creationId: creation!.id, format: "square", status: "done", outputAssetIds: [asset.id] });
    }
    return creation!;
  };
  return { ...user, projectId, loaf: await make("Loaf"), cake: await make("Cake"), draft: await make("Draft", false) };
}

/** As the client's browser: no cookie, no key. */
async function visitor(method: "GET" | "POST", path: string, payload?: unknown) {
  const res = await (await getApp()).inject({ method, url: path, payload: payload as never });
  return { status: res.statusCode, raw: res.body, data: res.headers["content-type"]?.toString().includes("json") ? JSON.parse(res.body).data : null };
}
const tokenOf = (url: string) => new URL(url).pathname.split("/").pop()!;

describe("client approval", () => {
  it("shows finished posts to a client without an account and takes their answers", async () => {
    const { api, projectId, loaf, cake, userId } = await posts();
    const made = await api.ok("POST", `/projects/${projectId}/approvals`, { from: "2027-01-01", to: "2027-01-31" });
    expect(made.posts).toHaveLength(2);
    expect(made.leftOut).toMatchObject([{ title: "Draft", state: "not rendered" }]);
    const token = tokenOf(made.url);

    const page = await visitor("GET", `/api/review/${token}`);
    expect(page.data.posts.map((p: any) => [p.title, p.status, p.files.length])).toEqual([["Loaf", "waiting", 1], ["Cake", "waiting", 1]]);
    // Nothing about the account or the workspace leaks.
    for (const secret of [userId, projectId, loaf.id, cake.id]) expect(page.raw).not.toContain(secret);
    expect((await visitor("GET", page.data.posts[0].files[0].url)).raw).toBe("Loaf");

    const answer = (i: number, body: object) => visitor("POST", `/api/review/${token}/posts/${page.data.posts[i].id}`, { version: page.data.posts[i].version, reviewer: "Ana", ...body });
    expect((await answer(0, { status: "changes" })).status).toBe(400);
    expect((await answer(0, { status: "approved", reviewer: " " })).status).toBe(400);
    expect((await answer(0, { status: "approved" })).status).toBe(200);
    expect((await answer(1, { status: "changes", comment: "More icing" })).status).toBe(200);

    const [link] = await api.ok("GET", `/projects/${projectId}/approvals`);
    expect(link.posts).toMatchObject([{ title: "Loaf", status: "approved", reviewer: "Ana" }, { title: "Cake", status: "changes", comment: "More icing" }]);
    const calendar = await api.ok("GET", `/projects/${projectId}/calendar?from=2027-01-01&to=2027-01-31`);
    expect(calendar.map((c: any) => c.approval)).toEqual(["approved", "changes", null]);
  });

  it("asks again after an edit, and never shows or approves an old version", async () => {
    const { api, projectId, loaf } = await posts();
    const made = await api.ok("POST", `/projects/${projectId}/approvals`, { creationIds: [loaf.id] });
    const path = `/api/review/${tokenOf(made.url)}`;
    const [seen] = (await visitor("GET", path)).data.posts;
    const approve = (version: string) => visitor("POST", `${path}/posts/${seen.id}`, { status: "approved", reviewer: "Ana", version });
    expect((await approve(seen.version)).status).toBe(200);
    expect((await api.ok("GET", `/creations/${loaf.id}`)).approval).toMatchObject({ status: "approved" });

    await api.ok("PUT", `/creations/${loaf.id}`, { spec: spec("Other bread") });
    expect((await api.ok("GET", `/creations/${loaf.id}`)).approval).toMatchObject({ status: "waiting" });
    const [now] = (await visitor("GET", path)).data.posts;
    expect(now).toMatchObject({ status: "waiting", files: [] });
    expect((await approve(seen.version)).status).toBe(409);
    expect((await approve(now.version)).status).toBe(409);
  });

  it("shows the agency's name, website and a small logo, and keeps only the picture's pixels", async () => {
    const { api, projectId, loaf } = await posts();
    const path = `/api/review/${tokenOf((await api.ok("POST", `/projects/${projectId}/approvals`, { creationIds: [loaf.id] })).url)}`;
    expect((await visitor("GET", path)).data.agency).toEqual({ name: null, website: null, logo: null });

    const big = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#123456" } }).jpeg().withExif({ IFD0: { Copyright: "secret-note" } }).toBuffer();
    await api.ok("PUT", "/settings/agency", { name: "Studio North", website: "studionorth.com", logo: `data:image/jpeg;base64,${big.toString("base64")}` });
    const { agency } = (await visitor("GET", path)).data;
    expect(agency).toMatchObject({ name: "Studio North", website: "https://studionorth.com" });
    const logo = Buffer.from(agency.logo.replace("data:image/png;base64,", ""), "base64");
    expect(await sharp(logo).metadata()).toMatchObject({ format: "png", width: 288, height: 144 });
    expect(logo.includes("secret-note")).toBe(false);

    for (const bad of [{ logo: "data:image/svg+xml;base64,PHN2Zy8+" }, { logo: "data:image/png;base64,AAAA" }, { website: "javascript:alert(1)" }, { name: "" }]) expect((await api.put("/settings/agency", bad)).status, JSON.stringify(bad)).toBe(400);
    await api.ok("PUT", "/settings/agency", { logo: null });
    expect((await visitor("GET", path)).data.agency).toEqual({ name: "Studio North", website: "https://studionorth.com", logo: null });
  });

  it("opens only with a genuine, open link, and only for its own posts", async () => {
    const { api, projectId, loaf, cake, draft } = await posts();
    const url = (await api.ok("POST", `/projects/${projectId}/approvals`, { creationIds: [loaf.id] })).url;
    const other = (await api.ok("POST", `/projects/${projectId}/approvals`, { creationIds: [cake.id] })).url;
    const token = tokenOf(url);
    const [id, sig] = token.split(".");
    for (const bad of [id, `${id}.`, `${id}.${sig![0] === "A" ? "B" : "A"}${sig!.slice(1)}`, `${tokenOf(other).split(".")[0]}.${sig}`, "x.y"]) expect((await visitor("GET", `/api/review/${bad}`)).status, bad).toBe(404);
    const [cakePost] = (await visitor("GET", `/api/review/${tokenOf(other)}`)).data.posts;
    expect((await visitor("POST", `/api/review/${token}/posts/${cakePost.id}`, { status: "approved", reviewer: "Ana", version: cakePost.version })).status).toBe(404);

    const stranger = await readyUser();
    expect((await stranger.api.post(`/projects/${stranger.project.id}/approvals`, { creationIds: [loaf.id] })).status).toBe(404);
    expect((await stranger.api.delete(`/approvals/${id}`)).status).toBe(404);
    expect((await api.post(`/projects/${projectId}/approvals`, { creationIds: [draft.id] })).status).toBe(400);

    await api.ok("DELETE", `/approvals/${id}`);
    expect((await visitor("GET", `/api/review/${token}`)).status).toBe(404);
    await dataDb.update(schema.approvalLinks).set({ expiresAt: new Date(0) });
    expect((await visitor("GET", `/api/review/${tokenOf(other)}`)).status).toBe(404);
  });
});

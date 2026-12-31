import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { isSignedAssetRequest, signedAssetUrl } from "../src/lib/asset-links";
import { startGuardProxy } from "../src/lib/guard-proxy";
import { mediaRoot, saveAsset } from "../src/lib/media-store";
import { withPage } from "../src/services/browser";
import { findQuote } from "../src/services/ingest/extract";
import { pointIds } from "../src/services/ingest";
import { getApp, readyUser } from "./client";

/** The status line a proxy answers a CONNECT with. */
const tunnel = (proxy: string, target: string) =>
  new Promise<string>((resolve, reject) => {
    const socket = connect(Number(new URL(proxy).port), "127.0.0.1", () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    socket.once("data", (data) => (resolve(String(data).split("\r\n")[0]!), socket.destroy()));
    socket.once("error", reject);
  });

describe("guard proxy", () => {
  it("refuses a name that resolves to a private address at the moment it connects", async () => {
    const proxy = await startGuardProxy({ resolveHost: async () => ["127.0.0.1"] });
    expect(await tunnel(proxy.url, "rebind.example:443")).toContain("502");
    expect(await tunnel(proxy.url, "127.0.0.1:443")).toContain("403");
    expect(await tunnel(proxy.url, "[::1]:443")).toContain("403");
    expect(await tunnel(proxy.url, "example.com:22")).toContain("403");
    await proxy.close();
  });

  it("passes allowed traffic through, plain and tunnelled", async () => {
    const site = createServer((_req, res) => res.end("hello"));
    await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
    const port = (site.address() as AddressInfo).port;
    const proxy = await startGuardProxy({ allowPrivateNetwork: true, allowedPorts: [port] });
    expect(await tunnel(proxy.url, `127.0.0.1:${port}`)).toContain("200");
    await proxy.close();
    await new Promise((resolve) => site.close(resolve));
  });
});

describe("drawing pages", () => {
  it("load files from their own folder only", { timeout: 60_000 }, async () => {
    const { project } = await readyUser();
    const asset = await saveAsset({ projectId: project.id, source: "upload", role: "photo", name: "x", bytes: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/>"), mime: "image/svg+xml" });
    const file = path.join(mediaRoot(), asset.path);
    const load = (folder: string) =>
      withPage({ width: 100, height: 100, folder }, (page) => page.goto(pathToFileURL(file).href).then(() => true, () => false));
    expect(await load(path.dirname(file))).toBe(true);
    expect(await load(path.join(mediaRoot(), "elsewhere"))).toBe(false);
  });
});

describe("signed file links", () => {
  it("open one file without signing in, until they expire", async () => {
    const { project } = await readyUser();
    const asset = await saveAsset({ projectId: project.id, source: "render", role: "captions", name: "x", bytes: Buffer.from("hi"), mime: "text/vtt" });
    const url = new URL(signedAssetUrl(asset.id));
    const get = async (target: string) => (await (await getApp()).inject({ method: "GET", url: target })).statusCode;
    expect(await get(url.pathname + url.search)).toBe(200);
    expect(await get(url.pathname)).toBe(401);
    const other = await saveAsset({ projectId: project.id, source: "render", role: "captions", name: "y", bytes: Buffer.from("no"), mime: "text/vtt" });
    expect(await get(`/api/assets/${other.id}/file${url.search}`)).toBe(401);
    const query = Object.fromEntries(url.searchParams);
    expect(isSignedAssetRequest(asset.id, { ...query, expires: String(Number(query.expires) + 1) })).toBe(false);
  });
});

describe("reading a site", () => {
  it("finds quotes in any script", () => {
    const pages = [{ url: "https://a.example/", title: null, markdown: "Свежий хлеб каждое утро до шести часов." }];
    expect(findQuote("Свежий хлеб каждое утро", pages)).toBe("https://a.example/");
    expect(findQuote("Скидка девяносто процентов", pages)).toBeNull();
  });

  it("keeps a selling point's id across reads and never reuses one", () => {
    const old = [
      { id: "p1", title: "Baked by 6am", detail: "", kind: "benefit" as const, source: null },
      { id: "p2", title: "Free pickup", detail: "", kind: "offer" as const, source: { quote: "Free pickup in East Austin", url: "https://a.example/" } },
    ];
    const idFor = pointIds(old, ["p7"]);
    expect(idFor("Organic flour", "")).toBe("p8");
    expect(idFor("Collect it free", "Free pickup in East Austin")).toBe("p2");
    expect(idFor("Baked by 6am!", "")).toBe("p1");
    expect(idFor("Baked by 6am", "")).toBe("p9");
  });
});

describe("migrations", () => {
  it("closes older duplicate renders before allowing only one active per creation", async () => {
    const pg = new PGlite();
    const run = async (name: string) => pg.exec((await readFile(new URL(`../drizzle-data/${name}.sql`, import.meta.url), "utf8")).replaceAll("--> statement-breakpoint", ""));
    await run("0000_cold_jean_grey");
    await pg.exec(`
      INSERT INTO projects (id, user_id, name, url, domain) VALUES ('00000000-0000-4000-8000-000000000001', 'u', 'n', 'u', 'd');
      INSERT INTO creations (id, project_id, type, title, format, spec) VALUES ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'image', 't', 'square', '{}');
      INSERT INTO renders (project_id, creation_id, format, status, created_at) SELECT '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'square', 'running', now() - n * interval '1 minute' FROM generate_series(1, 3) n;`);
    await run("0001_creation_revisions");
    const { rows } = await pg.query<{ status: string }>("SELECT status FROM renders ORDER BY created_at DESC");
    expect(rows.map((r) => r.status)).toEqual(["running", "failed", "failed"]);
    await pg.close();
  });
});

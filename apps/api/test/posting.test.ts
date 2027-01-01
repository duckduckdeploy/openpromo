import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { creationSpec } from "@openpromo/shared";
import { eq, sql } from "drizzle-orm";
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dataDb, schema } from "../src/db";
import { env } from "../src/env";
import { addressProblem, postJson } from "../src/lib/post-json";
import { localNow, MAX_ATTEMPTS, sendDuePosts } from "../src/services/posting";
import { brandedProject } from "./branded";
import { client } from "./client";

/** The user's posting tool. */
const got: { headers: Record<string, unknown>; body: string }[] = [];
let answers: number[] = [];
const tool = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c)).on("end", () => {
    got.push({ headers: req.headers, body });
    const status = answers.shift() ?? 200;
    res.writeHead(status, status === 302 ? { location: "/elsewhere" } : {}).end();
  });
});
let url = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => tool.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(tool.address() as AddressInfo).port}/hook`;
});
afterAll(() => void tool.close());
beforeEach(async () => {
  got.length = 0;
  answers = [];
  await dataDb.delete(schema.webhooks);
});

const DAY = "2027-02-09";
const AT = (time: string) => new Date(`${DAY}T${time}:00Z`);
const settings = (over: object = {}) => ({ url, time: "09:00", timezone: "UTC", ...over });

/** A project that posts from 09:00 UTC, set up before the day. */
async function posting(over: object = {}) {
  const user = await brandedProject();
  const hook = await user.api.ok("PUT", `/projects/${user.project.id}/posting`, settings(over));
  await dataDb.update(schema.webhooks).set({ startsOn: "2027-02-01" });
  return { ...user, hook };
}

async function rendered(projectId: string, title: string, over: object = {}) {
  const spec = creationSpec.parse({ scenes: [{ id: "s1", layout: "hero", text: { headline: title } }] });
  const [creation] = await dataDb.insert(schema.creations).values({ projectId, type: "image", title, format: "square", spec, caption: `${title} #bread`, status: "done", plannedFor: DAY, ...over }).returning();
  const [asset] = await dataDb.insert(schema.assets).values({ projectId, kind: "image", role: "output", source: "render", name: title, mime: "image/png", path: `${title}.png`, bytes: 1, creationId: creation!.id }).returning();
  await dataDb.insert(schema.renders).values({ projectId, creationId: creation!.id, format: "square", status: "done", outputAssetIds: [asset!.id], posterAssetId: asset!.id, specHash: sql`(select md5(${schema.creations.spec}::text) from ${schema.creations} where ${schema.creations.id} = ${creation!.id})` });
  return creation!;
}
const retryNow = () => dataDb.update(schema.deliveries).set({ nextAttemptAt: new Date(0) }).where(eq(schema.deliveries.status, "pending"));

describe("handing posts over for posting", () => {
  it("sends a due post once, signed, with its caption and files", async () => {
    const { project, hook, api } = await posting();
    const post = await rendered(project.id, "Warm at six");
    await rendered(project.id, "Tomorrow", { plannedFor: "2027-02-10" });
    await rendered(project.id, "Edited since", { status: "ready" }).then((c) => dataDb.update(schema.renders).set({ specHash: "old" }).where(eq(schema.renders.creationId, c.id)));

    expect(await sendDuePosts(AT("08:59"))).toBe(0);
    expect(got).toHaveLength(0);
    // Two runs at the same moment still send it once.
    await Promise.all([sendDuePosts(AT("09:00")), sendDuePosts(AT("09:00"))]);
    await sendDuePosts(AT("09:05"));
    expect(got).toHaveLength(1);

    const { headers, body } = got[0]!;
    const message = JSON.parse(body);
    expect(message).toMatchObject({ type: "post.due", data: { id: post.id, project: { name: "Acme" }, date: DAY, title: "Warm at six", caption: "Warm at six #bread", files: [{ mime: "image/png", size: "1:1", use: "media" }] } });
    expect(message.data.files[0].url).toMatch(/^http:\/\/localhost:4100\/api\/assets\/.+sig=/);
    // As a Standard Webhooks library does it.
    const key = Buffer.from(hook.secret.slice("whsec_".length), "base64");
    expect(headers["webhook-signature"]).toBe(`v1,${createHmac("sha256", key).update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`).digest("base64")}`);

    // Moving it does not send it again; asking for it does, under a new id.
    await api.ok("PATCH", `/creations/${post.id}`, { plannedFor: "2027-02-11" });
    await sendDuePosts(new Date("2027-02-11T10:00:00Z"));
    expect(got).toHaveLength(1);
    expect(await api.ok("POST", `/creations/${post.id}/send`)).toMatchObject({ status: "sent" });
    expect(got).toHaveLength(2);
    expect(got[1]!.headers["webhook-id"]).not.toBe(headers["webhook-id"]);
  });

  it("does not skip a time just before midnight", async () => {
    const { project } = await posting({ time: "23:58" });
    await rendered(project.id, "Late");
    await sendDuePosts(AT("23:55"));
    expect(got).toHaveLength(0);
    await sendDuePosts(new Date("2027-02-10T00:03:00Z"));
    expect(got).toHaveLength(1);
  });

  it("waits for a client who was asked, and can hold back what nobody approved", async () => {
    const { api, project } = await posting();
    const post = await rendered(project.id, "For the client");
    const { url: page } = await api.ok("POST", `/projects/${project.id}/approvals`, { creationIds: [post.id] });
    await sendDuePosts(AT("10:00"));
    expect(got).toHaveLength(0);
    const token = new URL(page).pathname.split("/").pop();
    const answer = async (status: string) => {
      const [item] = (await api.ok("GET", `/review/${token}`)).posts;
      return api.post(`/review/${token}/posts/${item.id}`, { status, version: item.version, reviewer: "Ana", comment: status === "changes" ? "Shorter" : "" });
    };
    expect((await answer("changes")).status).toBe(200);
    await sendDuePosts(AT("10:05"));
    expect(got).toHaveLength(0);
    expect((await answer("approved")).status).toBe(200);
    await sendDuePosts(AT("10:10"));
    expect(got).toHaveLength(1);

    await dataDb.update(schema.webhooks).set({ onlyApproved: true });
    await rendered(project.id, "Nobody asked");
    await sendDuePosts(AT("10:15"));
    expect(got).toHaveLength(1);
  });

  it("tries again under the same id, then gives up and says why", async () => {
    const { api, project } = await posting();
    await rendered(project.id, "Retry");
    answers = [500, 302];
    await sendDuePosts(AT("09:00"));
    await sendDuePosts(AT("09:01"));
    expect(got).toHaveLength(1); // Not before its time.
    const list = async () => (await api.ok("GET", `/projects/${project.id}/posting`)).deliveries[0];
    expect(await list()).toMatchObject({ status: "pending", attempts: 1, error: "The address answered 500." });
    await retryNow();
    await sendDuePosts(AT("09:10"));
    expect((await list()).error).toContain("redirect (302)");
    expect(got).toHaveLength(2); // The redirect was not followed.
    answers = Array(10).fill(503);
    for (let i = 0; i < 5; i++) {
      await retryNow();
      await sendDuePosts(AT("09:20"));
    }
    expect(got).toHaveLength(MAX_ATTEMPTS);
    expect(new Set(got.map((g) => g.headers["webhook-id"])).size).toBe(1);
    expect(await list()).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });
  });

  it("is set up by the owner in the dashboard, keeps its secret to them, and sends nothing by being saved", async () => {
    const { api, project } = await brandedProject();
    const path = `/projects/${project.id}/posting`;
    expect(await api.ok("GET", path)).toEqual({ active: false, webhook: null, deliveries: [] });
    expect((await api.post(`${path}/test`)).status).toBe(400);
    for (const bad of [{ time: "9" }, { timezone: "Mars/Base" }, { url: "ftp://example.com" }, { url: "nonsense" }]) expect((await api.put(path, settings(bad))).status).toBe(400);

    const saved = await api.ok("PUT", path, settings({ time: "00:00" }));
    expect(saved.startsOn > localNow("UTC").day).toBe(true);
    const [row] = await dataDb.select().from(schema.webhooks);
    expect(row!.secret).not.toContain("whsec_");
    expect((await api.ok("PUT", path, settings({ time: "00:00" }))).secret).toBe(saved.secret);
    expect((await api.ok("PUT", path, settings({ newSecret: true }))).secret).not.toBe(saved.secret);

    await api.ok("POST", `${path}/test`);
    expect(JSON.parse(got[0]!.body)).toMatchObject({ type: "test", data: { files: [] } });
    answers = [404];
    expect((await api.post(`${path}/test`)).body.error?.message).toBe("The address answered 404.");

    const { key } = await api.ok("POST", "/api-keys", { name: "agent" });
    const agent = client({ apiKey: key });
    expect(await agent.ok("GET", path)).toMatchObject({ active: true, webhook: null });
    expect((await agent.put(path, settings())).status).toBe(403);
    const post = await rendered(project.id, "By an agent");
    expect((await agent.post(`/creations/${post.id}/send`)).status).toBe(403);
    await api.ok("DELETE", path);
    expect((await api.ok("GET", path)).active).toBe(false);
  });

  it("reaches public https addresses only, unless the install allows more", async () => {
    vi.spyOn(env, "WEBHOOK_ALLOW_PRIVATE_NETWORK", "get" as never).mockReturnValue("false" as never);
    for (const bad of [url, "https://127.0.0.1/x", "https://10.0.0.5/x", "https://[::1]/x", "https://localhost/x", "https://169.254.169.254/latest", "http://example.com/x", "https://user:pass@example.com/x", "https://example.com:8443/x"]) {
      expect(addressProblem(bad), bad).toBeTruthy();
      await expect(postJson(bad, {}, "{}"), bad).rejects.toThrow();
    }
    expect(addressProblem("https://hooks.example.com/x")).toBeNull();
    expect(got).toHaveLength(0);
    vi.restoreAllMocks();
  });

  it("knows the day and time where the business is", () => {
    const at = new Date("2027-02-09T23:30:00Z");
    expect(localNow("Pacific/Auckland", at)).toEqual({ day: "2027-02-10", time: "12:30" });
    expect(localNow("America/Los_Angeles", at)).toEqual({ day: "2027-02-09", time: "15:30" });
    expect(localNow("UTC", new Date("2027-02-09T00:05:00Z"))).toEqual({ day: "2027-02-09", time: "00:05" });
  });
});

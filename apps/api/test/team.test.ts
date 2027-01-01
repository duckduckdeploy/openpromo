import { readdir, readFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dataDb, db, schema } from "../src/db";
import { brandedProject } from "./branded";
import { type Client, client, getApp, signUp } from "./client";

const tokenOf = (url: string) => new URL(url).pathname.split("/").pop()!;

async function member(owner: Client, projectId: string, role: "editor" | "viewer", name = "Sam") {
  const invite = await owner.ok("POST", `/projects/${projectId}/invites`, { role });
  const user = await signUp(name);
  expect(await user.api.ok("POST", `/join/${tokenOf(invite.url)}`)).toEqual({ projectId });
  return { ...user, token: tokenOf(invite.url) };
}

async function content(projectId: string) {
  const [idea] = await dataDb.insert(schema.ideas).values({ projectId, type: "image", channel: "instagram", goal: "proof", title: "Idea", hook: "Hi" }).returning();
  const [asset] = await dataDb.insert(schema.assets).values({ projectId, kind: "image", role: "photo", source: "upload", name: "x", mime: "image/png", path: "x.png", bytes: 1 } as typeof schema.assets.$inferInsert).returning();
  const [link] = await dataDb.insert(schema.approvalLinks).values({ projectId, title: "Page", expiresAt: new Date(Date.now() + 1e8) }).returning();
  const [plan] = await dataDb.insert(schema.contentPlans).values({ projectId, days: ["2027-02-02"], maxUsd: 1, status: "done" }).returning();
  return { idea: idea!.id, asset: asset!.id, link: link!.id, plan: plan!.id };
}

describe("team access", () => {
  it("lets a viewer read everything and change nothing, on every route", async () => {
    const { api, project } = await brandedProject();
    const creation = await api.ok("POST", `/projects/${project.id}/creations`, { type: "image", brief: "Bread" });
    const ids = await content(project.id);
    const viewer = await member(api, project.id, "viewer");
    const stranger = await signUp("Stranger");
    const p = `/projects/${project.id}`;
    const range = "from=2027-02-01&to=2027-02-28";

    for (const path of [p, `${p}/pages`, `${p}/members`, `${p}/ideas`, `${p}/creations`, `${p}/assets`, `${p}/reviews`, `${p}/posting`, `${p}/approvals`, `${p}/plan?${range}`, `${p}/dates?${range}`, `${p}/calendar?${range}`, `${p}/export?${range}`, `${p}/renders/estimate?${range}`, `/creations/${creation.id}`]) {
      expect((await viewer.api.get(path)).status, `viewer GET ${path}`).toBe(200);
      expect((await stranger.api.get(path)).status, `stranger GET ${path}`).toBe(404);
    }

    // Every route that changes something, with ids that exist, taken from the source: a new one is covered too.
    const value: Record<string, string> = { ":projectId": project.id, ":creationId": creation.id, ":ideaId": ids.idea, ":assetId": ids.asset, ":linkId": ids.link, ":planId": ids.plan, ":renderId": creation.id, ":inviteId": creation.id, ":userId": "someone" };
    const folder = new URL("../src/routes/", import.meta.url);
    const source = (await Promise.all((await readdir(folder)).map((file) => readFile(new URL(file, folder), "utf8")))).join("\n");
    const writes = [...source.matchAll(/app\.(post|put|patch|delete)(?:<[^(]*>)?\("(\/(?:projects|creations|ideas|assets|approvals|plans|renders)\/:[^"]*)"/g)].map((m) => `${m[1]!.toUpperCase()} /api${m[2]}`);
    expect(writes.length).toBeGreaterThan(25);
    for (const route of writes) {
      const [method, path] = route.split(" ") as ["POST", string];
      const url = path.replace(/:\w+/g, (key) => value[key] ?? expect.fail(`no test value for ${key} in ${route}`));
      expect((await viewer.api.request(method, url, method === ("DELETE" as string) ? undefined : {})).status, `viewer ${route}`).toBe(403);
      expect((await stranger.api.request(method, url, method === ("DELETE" as string) ? undefined : {})).status, `stranger ${route}`).toBe(404);
    }
    expect(await api.ok("GET", `${p}/ideas`)).toHaveLength(1);
  });

  it("lets an editor work on the owner's key and limits, but not run the project", async () => {
    const { api, project, userId } = await brandedProject();
    const editor = await member(api, project.id, "editor");
    expect(await editor.api.ok("GET", "/projects")).toMatchObject([{ id: project.id, role: "editor" }]);
    expect(await api.ok("GET", "/projects")).toMatchObject([{ id: project.id, role: "owner" }]);

    await editor.api.ok("POST", `/projects/${project.id}/ideas`, { count: 1 });
    await editor.api.ok("POST", `/projects/${project.id}/creations`, { type: "image", brief: "Bread" });
    const spent = await db.select().from(schema.usageLog).where(eq(schema.usageLog.projectId, project.id));
    expect(spent.length).toBeGreaterThanOrEqual(2);
    expect(new Set(spent.map((s) => s.userId))).toEqual(new Set([userId]));
    await api.ok("PUT", `/projects/${project.id}/budget`, { monthlyBudgetUsd: 0.01 });
    expect((await editor.api.post(`/projects/${project.id}/ideas`, { count: 1 })).status).toBe(402);

    const refused: [Promise<{ status: number }>, string][] = [
      [editor.api.put(`/projects/${project.id}/budget`, { monthlyBudgetUsd: null }), "budget"],
      [editor.api.post(`/projects/${project.id}/invites`, { role: "editor" }), "invite"],
      [editor.api.patch(`/projects/${project.id}/members/${editor.userId}`, { role: "viewer" }), "role"],
      [editor.api.delete(`/projects/${project.id}`), "delete"],
    ];
    for (const [reply, what] of refused) expect((await reply).status, what).toBe(403);
    expect((await editor.api.ok("GET", `/projects/${project.id}/members`)).invites).toEqual([]);
  });

  it("uses an invitation once, and only while it is open", async () => {
    const { api, project } = await brandedProject();
    const sam = await member(api, project.id, "viewer");
    const late = await signUp("Late");
    expect((await late.api.post(`/join/${sam.token}`)).status).toBe(404);

    const invite = await api.ok("POST", `/projects/${project.id}/invites`, { role: "editor", email: "kim@example.test" });
    const token = tokenOf(invite.url);
    expect(invite).toMatchObject({ email: "kim@example.test", emailed: false });
    // Anyone can see what it is for; joining needs an account.
    const open = await (await getApp()).inject({ method: "GET", url: `/api/join/${token}` });
    expect(open.json().data).toEqual({ project: "Acme", role: "editor", from: "Tester" });
    expect((await (await getApp()).inject({ method: "POST", url: `/api/join/${token}`, headers: { origin: "http://localhost:3200" }, payload: {} })).statusCode).toBe(401);
    expect((await api.post(`/join/${token}`)).status).toBe(409);
    expect((await late.api.post(`/join/${invite.id}.forged`)).status).toBe(404);

    const both = await Promise.all([late.api.post(`/join/${token}`), sam.api.post(`/join/${token}`)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 404]);

    const expired = await api.ok("POST", `/projects/${project.id}/invites`, { role: "editor" });
    await dataDb.update(schema.projectInvites).set({ expiresAt: new Date(0) });
    expect((await (await signUp()).api.post(`/join/${tokenOf(expired.url)}`)).status).toBe(404);
    const withdrawn = await api.ok("POST", `/projects/${project.id}/invites`, { role: "editor" });
    await api.ok("DELETE", `/projects/${project.id}/invites/${withdrawn.id}`);
    expect((await (await signUp()).api.post(`/join/${tokenOf(withdrawn.url)}`)).status).toBe(404);
  });

  it("ends access when someone is removed, leaves or deletes their account, and keeps agents from letting people in", async () => {
    const { api, project } = await brandedProject();
    const sam = await member(api, project.id, "viewer", "Sam");
    const kim = await member(api, project.id, "editor", "Kim");
    expect((await api.ok("GET", `/projects/${project.id}/members`)).people.map((x: any) => [x.name, x.role])).toEqual([["Tester", "owner"], ["Sam", "viewer"], ["Kim", "editor"]]);

    expect((await sam.api.delete(`/projects/${project.id}/members/${kim.userId}`)).status).toBe(403);
    await api.ok("PATCH", `/projects/${project.id}/members/${sam.userId}`, { role: "editor" });
    expect((await sam.api.patch(`/projects/${project.id}`, { name: "Renamed" })).status).toBe(200);
    await sam.api.ok("DELETE", `/projects/${project.id}/members/${sam.userId}`);
    expect((await sam.api.get(`/projects/${project.id}`)).status).toBe(404);

    await kim.api.ok("POST", "/account/delete", { password: "correct horse battery" });
    expect(await dataDb.select().from(schema.projectMembers).where(eq(schema.projectMembers.projectId, project.id))).toHaveLength(0);

    const { key } = await api.ok("POST", "/api-keys", { name: "agent" });
    const agent = client({ apiKey: key });
    expect((await agent.get(`/projects/${project.id}/members`)).status).toBe(200);
    expect((await agent.post(`/projects/${project.id}/invites`, { role: "editor" })).status).toBe(403);
  });
});

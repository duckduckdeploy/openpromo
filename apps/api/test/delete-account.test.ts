import { existsSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { dataDb, db, schema } from "../src/db";
import { mediaRoot, saveAsset } from "../src/lib/media-store";
import { client, readyUser } from "./client";

const file = (projectId: string) => saveAsset({ projectId, source: "render", role: "photo", name: "x", bytes: Buffer.from("x"), mime: "text/vtt" });

it("deletes the account, its projects and files after checking the password, and nobody else's", async () => {
  const leaving = await readyUser();
  const staying = await readyUser();
  const mine = await file(leaving.project.id);
  const theirs = await file(staying.project.id);
  const { key } = await leaving.api.ok<{ key: string }>("POST", "/api-keys", { name: "agent" });

  // Not with a wrong password, and not with an API key.
  expect((await leaving.api.post("/account/delete", { password: "wrong password" })).status).toBe(400);
  expect((await client({ apiKey: key }).post("/account/delete", { password: "correct horse battery" })).status).toBe(403);
  expect(existsSync(path.join(mediaRoot(), mine.path))).toBe(true);

  // Guessing stops after ten tries, for that account only.
  for (let i = 0; i < 10; i++) await staying.api.post("/account/delete", { password: "guess" });
  expect((await staying.api.post("/account/delete", { password: "correct horse battery" })).status).toBe(429);

  await leaving.api.ok("POST", "/account/delete", { password: "correct horse battery" });
  expect((await leaving.api.get("/me")).status).toBe(401);
  expect((await client({ apiKey: key }).get("/me")).status).toBe(401);
  expect(await db.select().from(schema.user).where(eq(schema.user.id, leaving.userId))).toEqual([]);
  expect(await db.select().from(schema.userSettings).where(eq(schema.userSettings.userId, leaving.userId))).toEqual([]);
  expect(await dataDb.select().from(schema.assets).where(eq(schema.assets.projectId, leaving.project.id))).toEqual([]);
  expect(existsSync(path.join(mediaRoot(), leaving.project.id))).toBe(false);

  expect((await staying.api.get(`/projects/${staying.project.id}`)).status).toBe(200);
  expect(existsSync(path.join(mediaRoot(), theirs.path))).toBe(true);

  // A picture that arrives after the deletion leaves no file behind.
  await expect(file(leaving.project.id)).rejects.toBeTruthy();
  const { readdirSync } = await import("node:fs");
  const folder = path.join(mediaRoot(), leaving.project.id);
  expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);
});

import { verifyPassword } from "better-auth/crypto";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { dataDb, db, schema } from "../db";
import { requireSessionUser, requireUser } from "../lib/context";
import { encrypt, newApiKey } from "../lib/crypto";
import { canSendMail } from "../lib/mail";
import { deleteProjectFiles } from "../lib/media-store";
import { AppError, badRequest, notFound, parse, parseChanges, uuidParam } from "../lib/errors";
import { fixedWindow } from "../lib/visitor";
import { env } from "../env";
import { isHybridApiError } from "@openpromo/hybridapi";
import { smallLogo } from "../services/agency";
import { getHybridApi, monthSpend, monthStart, verifyHybridKey } from "../lib/hybridapi";

async function settingsFor(userId: string) {
  const [row] = await db.select().from(schema.userSettings).where(eq(schema.userSettings.userId, userId)).limit(1);
  return {
    hasYepapiKey: Boolean(row?.yepapiKeyEnc),
    yepapiKeyHint: row?.yepapiKeyHint ?? null,
    yepapiKeyCheckedAt: row?.yepapiKeyCheckedAt ?? null,
    monthlyBudgetUsd: row?.monthlyBudgetUsd ?? null,
    agency: { name: row?.agencyName ?? null, website: row?.agencyWebsite ?? null, logo: row?.agencyLogo ?? null },
  };
}

export async function accountRoutes(app: FastifyInstance) {
  // What the signed-out pages need to know about this install.
  app.get("/auth-options", async () => ({ ok: true, data: { passwordReset: canSendMail } }));

  app.get("/me", async (request) => {
    const user = await requireUser(request);
    return {
      ok: true,
      data: {
        user: { id: user.id, email: user.email, name: user.name },
        settings: await settingsFor(user.id),
        // Where this install's agents connect, and its docs, for the setup prompt in Settings.
        links: { mcpUrl: `${env.API_URL.replace(/\/+$/, "")}/mcp`, docsUrl: `${env.WEB_URL.replace(/\/+$/, "")}/docs/mcp` },
      },
    };
  });

  // Store (or replace) the user's HybridAPI key. The key is checked first and never returned.
  // HybridAPI was called YepAPI until December 2026. The route's old name still works, and field names
  // and error codes that clients may read keep theirs.
  for (const path of ["/settings/hybridapi-key", "/settings/yepapi-key"]) {
    app.put(path, saveKey);
    app.delete(path, removeKey);
  }

  async function saveKey(request: FastifyRequest) {
    const user = await requireSessionUser(request);
    const { apiKey } = parse(z.object({ apiKey: z.string().trim().min(8).max(200) }), request.body);
    const check = await verifyHybridKey(apiKey);
    if (!check.ok) throw badRequest(check.message);
    const values = {
      yepapiKeyEnc: encrypt(apiKey),
      // The prefix (ha_sk_, or yep_sk_ on older keys) and the last four characters.
      yepapiKeyHint: `${/^[a-z]+_sk_/.exec(apiKey)?.[0] ?? ""}…${apiKey.slice(-4)}`,
      yepapiKeyCheckedAt: new Date(),
    };
    await db
      .insert(schema.userSettings)
      .values({ userId: user.id, ...values })
      .onConflictDoUpdate({ target: schema.userSettings.userId, set: values });
    return { ok: true, data: await settingsFor(user.id) };
  }

  async function removeKey(request: FastifyRequest) {
    const user = await requireSessionUser(request);
    await db
      .update(schema.userSettings)
      .set({ yepapiKeyEnc: null, yepapiKeyHint: null, yepapiKeyCheckedAt: null })
      .where(eq(schema.userSettings.userId, user.id));
    return { ok: true, data: await settingsFor(user.id) };
  }

  app.put("/settings/budget", async (request) => {
    const user = await requireSessionUser(request);
    const { monthlyBudgetUsd } = parse(z.object({ monthlyBudgetUsd: z.number().positive().max(100000).nullable() }), request.body);
    await db
      .insert(schema.userSettings)
      .values({ userId: user.id, monthlyBudgetUsd })
      .onConflictDoUpdate({ target: schema.userSettings.userId, set: { monthlyBudgetUsd } });
    return { ok: true, data: await settingsFor(user.id) };
  });

  // The agency's name, website and logo, for the pages its clients see.
  app.put("/settings/agency", { bodyLimit: 8 * 1024 * 1024 }, async (request) => {
    const user = await requireUser(request);
    const input = parseChanges(
      z.object({
        name: z.string().trim().min(1).max(80).nullable().optional(),
        website: z
          .string()
          .trim()
          .max(300)
          .transform((url) => (/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`))
          .refine((url) => /^https?:$/.test(URL.parse(url)?.protocol ?? ""), "is not a web address")
          .nullable()
          .optional(),
        /** A PNG, JPEG or WebP picture as a data URL. */
        logo: z.string().nullable().optional(),
      }),
      request.body,
    );
    const values = {
      ...(input.name !== undefined ? { agencyName: input.name } : {}),
      ...(input.website !== undefined ? { agencyWebsite: input.website } : {}),
      ...(input.logo !== undefined ? { agencyLogo: input.logo && (await smallLogo(input.logo)) } : {}),
    };
    await db.insert(schema.userSettings).values({ userId: user.id, ...values }).onConflictDoUpdate({ target: schema.userSettings.userId, set: values });
    return { ok: true, data: await settingsFor(user.id) };
  });

  // Spend the app has made with the user's key. The account's remaining balance is GET /balance.
  app.get("/usage", async (request) => {
    const user = await requireUser(request);
    const since = monthStart();
    const mine = and(eq(schema.usageLog.userId, user.id), gte(schema.usageLog.createdAt, since));
    const [total] = await db
      .select({ costUsd: sql<number>`round(coalesce(sum(${schema.usageLog.costUsd}), 0)::numeric, 4)::float8`, calls: sql<number>`count(*)::int` })
      .from(schema.usageLog)
      .where(mine);
    const byFeature = await db
      .select({
        feature: sql<string>`coalesce(${schema.usageLog.feature}, 'other')`,
        costUsd: sql<number>`round(sum(${schema.usageLog.costUsd})::numeric, 4)::float8`,
        calls: sql<number>`count(*)::int`,
      })
      .from(schema.usageLog)
      .where(mine)
      .groupBy(sql`1`)
      .orderBy(sql`2 desc`);
    const byDay = await db
      .select({
        day: sql<string>`to_char(date_trunc('day', ${schema.usageLog.createdAt}), 'YYYY-MM-DD')`,
        costUsd: sql<number>`round(sum(${schema.usageLog.costUsd})::numeric, 4)::float8`,
      })
      .from(schema.usageLog)
      .where(mine)
      .groupBy(sql`1`)
      .orderBy(sql`1`);
    const spentBy = await db
      .select({ projectId: schema.usageLog.projectId, costUsd: sql<number>`round(sum(${schema.usageLog.costUsd})::numeric, 4)::float8` })
      .from(schema.usageLog)
      .where(mine)
      .groupBy(schema.usageLog.projectId);
    const projects = await dataDb.select({ id: schema.projects.id, name: schema.projects.name, budgetUsd: schema.projects.monthlyBudgetUsd }).from(schema.projects).where(eq(schema.projects.userId, user.id)).orderBy(schema.projects.name);
    const byProject = projects.map((p) => ({ projectId: p.id, name: p.name, costUsd: spentBy.find((s) => s.projectId === p.id)?.costUsd ?? 0, budgetUsd: p.budgetUsd }));
    const recent = await db
      .select()
      .from(schema.usageLog)
      .where(eq(schema.usageLog.userId, user.id))
      .orderBy(desc(schema.usageLog.createdAt))
      .limit(50);
    return { ok: true, data: { since, total: total ?? { costUsd: 0, calls: 0 }, byFeature, byDay, byProject, recent } };
  });

  // The HybridAPI account balance (free to read) next to this month's spend and limit.
  app.get("/balance", async (request) => {
    const user = await requireUser(request);
    const hybrid = await getHybridApi({ userId: user.id, feature: "account", freeOnly: true });
    const [settings] = await db.select().from(schema.userSettings).where(eq(schema.userSettings.userId, user.id)).limit(1);
    const [usage] = await db
      .select({ calls: sql<number>`count(*) filter (where ${schema.usageLog.costUsd} > 0)::int` })
      .from(schema.usageLog)
      .where(and(eq(schema.usageLog.userId, user.id), gte(schema.usageLog.createdAt, monthStart())));
    const month = { calls: usage?.calls ?? 0, spentUsd: Math.round((await monthSpend(user.id)) * 10_000) / 10_000, budgetUsd: settings?.monthlyBudgetUsd ?? null };
    try {
      const { data } = await hybrid.account.balance();
      return { ok: true, data: { ...data, available: true, month, checkedAt: new Date() } };
    } catch (error) {
      if (isHybridApiError(error) && error.isNotFound) {
        return { ok: true, data: { balanceUsd: null, balanceCents: null, autoTopup: null, available: false, month, checkedAt: new Date() } };
      }
      throw error;
    }
  });

  // Deletes the account and everything in it. Always asks for the password, so an unlocked browser
  // is not enough.
  const guessAllowed = fixedWindow(10, 15 * 60_000);
  app.post("/account/delete", async (request) => {
    const user = await requireSessionUser(request);
    if (!guessAllowed(user.id)) throw new AppError(429, "rate_limited", "Too many attempts. Try again in 15 minutes.");
    const { password } = parse(z.object({ password: z.string().min(1).max(200) }), request.body);
    const [login] = await db
      .select({ hash: schema.account.password })
      .from(schema.account)
      .where(and(eq(schema.account.userId, user.id), eq(schema.account.providerId, "credential")))
      .limit(1);
    if (!login?.hash || !(await verifyPassword({ hash: login.hash, password }))) throw badRequest("That password is not right.");

    // Project data first: if this stops halfway the account is still there to try again from.
    const projects = await dataDb.delete(schema.projects).where(eq(schema.projects.userId, user.id)).returning({ id: schema.projects.id });
    await dataDb.delete(schema.projectMembers).where(eq(schema.projectMembers.userId, user.id));
    await dataDb.delete(schema.apiCache).where(eq(schema.apiCache.userId, user.id));
    for (const project of projects) await deleteProjectFiles(project.id);
    // Sessions, keys, settings, usage and connected agents go with the user row.
    await db.delete(schema.user).where(eq(schema.user.id, user.id));
    return { ok: true };
  });

  app.get("/api-keys", async (request) => {
    const user = await requireUser(request);
    const rows = await db
      .select({
        id: schema.apiKeys.id,
        name: schema.apiKeys.name,
        prefix: schema.apiKeys.prefix,
        lastUsedAt: schema.apiKeys.lastUsedAt,
        createdAt: schema.apiKeys.createdAt,
      })
      .from(schema.apiKeys)
      .where(eq(schema.apiKeys.userId, user.id))
      .orderBy(desc(schema.apiKeys.createdAt));
    return { ok: true, data: rows };
  });

  // The full key is returned once, here, and only its hash is stored.
  app.post("/api-keys", async (request, reply) => {
    const user = await requireSessionUser(request);
    const { name } = parse(z.object({ name: z.string().trim().min(1).max(80) }), request.body);
    const { key, prefix, hash } = newApiKey();
    const [row] = await db.insert(schema.apiKeys).values({ userId: user.id, name, prefix, hash }).returning();
    return reply.status(201).send({ ok: true, data: { id: row?.id, name, prefix, key } });
  });

  app.delete<{ Params: { id: string } }>("/api-keys/:id", async (request) => {
    const user = await requireSessionUser(request);
    const deleted = await db
      .delete(schema.apiKeys)
      .where(and(eq(schema.apiKeys.id, uuidParam(request.params.id, "API key")), eq(schema.apiKeys.userId, user.id)))
      .returning({ id: schema.apiKeys.id });
    if (!deleted.length) throw notFound("API key");
    return { ok: true };
  });
}

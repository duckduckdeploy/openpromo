import { brandProfile, LANGUAGE_KEYS, type BrandProfile, COUNTRIES } from "@openpromo/shared";
import { plannedDay } from "./creations";
import { and, asc, desc, eq, ne, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dataDb, db, schema } from "../db";
import { dispatch } from "../jobs/dispatch";
import { requireProject, type Role, requireSessionUser, requireUser } from "../lib/context";
import { AppError, badRequest, conflict, parse, parseChanges } from "../lib/errors";
import { deleteProjectFiles } from "../lib/media-store";
import { ingestGuardOptions } from "../lib/ingest-guard";
import { assertSafeUrl, SsrfError } from "../lib/ssrf";
import { withScheme } from "../lib/url";

/** A website address as typed ("acme.com", "https://www.acme.com/en") to a URL and its domain. */
async function websiteOf(input: string): Promise<{ url: string; domain: string }> {
  let url: URL;
  try {
    url = new URL(withScheme(input.trim()));
  } catch {
    throw badRequest("That does not look like a website address.");
  }
  url.hash = "";
  try {
    await assertSafeUrl(url.href, ingestGuardOptions());
  } catch (error) {
    if (error instanceof SsrfError) throw badRequest("Use a public website address (http or https).");
    throw badRequest(`Could not find ${url.hostname}. Check the address.`);
  }
  return { url: url.href, domain: url.hostname.replace(/^www\./, "") };
}

/** Section.field paths that differ between two profiles: what the user changed by hand. */
export function editedPaths(before: BrandProfile, after: BrandProfile): string[] {
  const paths: string[] = [];
  for (const section of ["identity", "audience", "positioning", "voice", "visual"] as const) {
    const a = before[section] as Record<string, unknown>;
    const b = after[section] as Record<string, unknown>;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) paths.push(`${section}.${key}`);
    }
  }
  for (const section of ["products", "flows"] as const) {
    if (JSON.stringify(before[section]) !== JSON.stringify(after[section])) paths.push(section);
  }
  return paths;
}

/** Reading the site spends from the user's key straight away, so a project needs one first. */
async function requireHybridKey(userId: string) {
  const [settings] = await db.select({ key: schema.userSettings.yepapiKeyEnc }).from(schema.userSettings).where(eq(schema.userSettings.userId, userId)).limit(1);
  if (!settings?.key) throw new AppError(400, "yepapi_key_missing", "Add your HybridAPI key in Settings before adding a website.");
}

async function startIngest(projectId: string, changes: { brand?: BrandProfile } = {}) {
  // One read at a time: a second request arriving together with the first finds nothing to claim.
  const [claimed] = await dataDb
    .update(schema.projects)
    .set({ ...changes, brandStatus: "ingesting", brandError: null, brandProgress: { step: "Queued", percent: 0 } })
    .where(and(eq(schema.projects.id, projectId), ne(schema.projects.brandStatus, "ingesting")))
    .returning({ id: schema.projects.id });
  if (!claimed) throw conflict("The website is already being read.");
  await dispatch("brand.ingest", { projectId }, (message) =>
    dataDb.update(schema.projects).set({ brandStatus: "failed", brandError: message, brandProgress: null }).where(eq(schema.projects.id, projectId)),
  );
}

export async function projectRoutes(app: FastifyInstance) {
  app.get("/projects", async (request) => {
    const user = await requireUser(request);
    const rows = await dataDb
      .select({
        id: schema.projects.id,
        name: schema.projects.name,
        url: schema.projects.url,
        domain: schema.projects.domain,
        brandStatus: schema.projects.brandStatus,
        brand: schema.projects.brand,
        createdAt: schema.projects.createdAt,
        role: sql<Role>`coalesce(${schema.projectMembers.role}, 'owner')`,
      })
      .from(schema.projects)
      .leftJoin(schema.projectMembers, and(eq(schema.projectMembers.projectId, schema.projects.id), eq(schema.projectMembers.userId, user.id)))
      .where(or(eq(schema.projects.userId, user.id), eq(schema.projectMembers.userId, user.id)))
      .orderBy(desc(schema.projects.createdAt));
    // The list needs only enough of the brand to draw a card.
    return {
      ok: true,
      data: rows.map(({ brand, ...row }) => ({
        ...row,
        tagline: brand?.identity.tagline ?? null,
        colors: brand ? { primary: brand.visual.colors.primary, background: brand.visual.colors.background, text: brand.visual.colors.text } : null,
        logoAssetId: brand?.visual.logoAssetId ?? null,
      })),
    };
  });

  // A project is a website: creating one starts reading it straight away.
  app.post("/projects", async (request, reply) => {
    const user = await requireUser(request);
    const input = parse(z.object({ url: z.string().trim().min(3).max(2000), name: z.string().trim().max(120).optional() }), request.body);
    await requireHybridKey(user.id);
    const { url, domain } = await websiteOf(input.url);
    const [project] = await dataDb
      .insert(schema.projects)
      .values({ userId: user.id, name: input.name || domain, url, domain })
      .returning();
    await startIngest(project!.id);
    return reply.status(201).send({ ok: true, data: { ...project!, brandStatus: "ingesting" } });
  });

  app.get<{ Params: { projectId: string } }>("/projects/:projectId", async (request) => {
    const user = await requireUser(request);
    return { ok: true, data: await requireProject(user, request.params.projectId) };
  });

  app.patch<{ Params: { projectId: string } }>("/projects/:projectId", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
    const input = parseChanges(
      z.object({ name: z.string().trim().min(1).max(120).optional(), context: z.record(z.string(), z.unknown()).optional(), language: z.enum(LANGUAGE_KEYS).optional(), country: z.enum(COUNTRIES).nullable().optional(), weeklyOffer: z.object({ weekday: z.number().int().min(1).max(7), text: z.string().trim().min(3).max(160), until: plannedDay.nullable().default(null) }).nullable().optional() }),
      request.body,
    );
    const [updated] = await dataDb.update(schema.projects).set(input).where(eq(schema.projects.id, project.id)).returning();
    return { ok: true, data: { ...updated, role: project.role } };
  });

  // The project's own monthly limit. Like the account's, it is set in the dashboard only: an agent
  // with an API key cannot raise it.
  app.put<{ Params: { projectId: string } }>("/projects/:projectId/budget", async (request) => {
    const user = await requireSessionUser(request);
    const project = await requireProject(user, request.params.projectId, "owner");
    const { monthlyBudgetUsd } = parse(z.object({ monthlyBudgetUsd: z.number().positive().max(100000).nullable() }), request.body);
    const [updated] = await dataDb.update(schema.projects).set({ monthlyBudgetUsd }).where(eq(schema.projects.id, project.id)).returning();
    return { ok: true, data: { ...updated, role: project.role } };
  });

  // Saves the user's edits to the brand profile. Changed fields are remembered, so reading the
  // website again later does not overwrite them.
  app.put<{ Params: { projectId: string } }>("/projects/:projectId/brand", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
    if (!project.brand) throw conflict("The brand profile is not ready yet.");
    const { brand } = parse(z.object({ brand: brandProfile }), request.body);
    const edited = [...new Set([...project.brand.edited, ...brand.edited, ...editedPaths(project.brand, brand)])];
    const next = { ...brand, edited };
    const [updated] = await dataDb.update(schema.projects).set({ brand: next }).where(eq(schema.projects.id, project.id)).returning();
    return { ok: true, data: { ...updated, role: project.role } };
  });

  // Reads the website again. `reset: true` also forgets manual edits.
  app.post<{ Params: { projectId: string } }>("/projects/:projectId/brand/refresh", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
    const { reset } = parse(z.object({ reset: z.boolean().default(false) }), request.body ?? {});
    await startIngest(project.id, reset && project.brand ? { brand: { ...project.brand, edited: [] } } : {});
    return { ok: true, data: { brandStatus: "ingesting" } };
  });

  // The pages the profile was built from, for checking where a claim came from.
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/pages", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
    const rows = await dataDb
      .select()
      .from(schema.brandPages)
      .where(eq(schema.brandPages.projectId, project.id))
      .orderBy(asc(schema.brandPages.fetchedAt));
    return { ok: true, data: rows };
  });

  app.delete<{ Params: { projectId: string } }>("/projects/:projectId", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId, "owner");
    await dataDb.delete(schema.projects).where(eq(schema.projects.id, project.id));
    await deleteProjectFiles(project.id);
    return { ok: true };
  });
}

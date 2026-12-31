import type { FastifyBaseLogger } from "fastify";
import { and, eq, sql } from "drizzle-orm";
import { dataDb, schema } from "../db";
import { runIngest } from "../services/ingest";
import { defineJob } from "./queue";

// Ingests open Chrome on several pages; two at a time is plenty for one server.
defineJob("brand.ingest", 2, async ({ projectId }, log) => {
  const started = Date.now();
  await runIngest(projectId);
  log.info({ projectId, ms: Date.now() - started }, "brand profile built");
});

/**
 * Website reads cut off by a restart. They are marked failed rather than run again, because part of
 * the reading may be paid for already. Reads still waiting in the queue ("Queued") are left to it.
 */
export async function failInterruptedReads(log: FastifyBaseLogger): Promise<void> {
  const rows = await dataDb
    .update(schema.projects)
    .set({ brandStatus: "failed", brandError: "The website read was interrupted by a restart. Run it again.", brandProgress: null })
    .where(and(eq(schema.projects.brandStatus, "ingesting"), sql`coalesce(${schema.projects.brandProgress}->>'step', '') <> 'Queued'`))
    .returning({ id: schema.projects.id });
  if (rows.length) log.warn({ projects: rows.map((r) => r.id) }, "website reads interrupted by a restart");
}

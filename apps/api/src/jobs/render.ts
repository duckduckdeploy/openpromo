import type { FastifyBaseLogger } from "fastify";
import { eq, inArray } from "drizzle-orm";
import { dataDb, schema } from "../db";
import { env } from "../env";
import { runRender } from "../services/render";
import { dispatch } from "./dispatch";
import { defineJob, enqueue } from "./queue";

// Several renders run at once while their media is made; RENDER_CONCURRENCY limits only the
// drawing (Chrome and ffmpeg), which is what loads the server (see withDrawSlot).
defineJob("render.run", env.RENDER_CONCURRENCY * 4, async ({ renderId }, log) => {
  const started = Date.now();
  const next = await runRender(renderId);
  log.info({ renderId, ms: Date.now() - started }, "render finished");
  if (next)
    await dispatch("render.run", { renderId: next }, async (message) => {
      const [failed] = await dataDb.update(schema.renders).set({ status: "failed", error: message }).where(eq(schema.renders.id, next)).returning({ creationId: schema.renders.creationId });
      if (failed) await dataDb.update(schema.creations).set({ status: "failed", error: message }).where(eq(schema.creations.id, failed.creationId));
    });
});

/**
 * Renders that were running when the worker stopped (a deploy or a restart) are queued again
 * when it starts. There is one worker per install, so a "running" render at start-up is one
 * nobody is working on. Nothing is paid twice: finished pictures and clips are reused, and media
 * jobs still open at HybridAPI are picked up where they were. Waiting renders are queued again too,
 * in case the stop came between saving one and queuing it; one that is in the queue twice runs once.
 */
export async function resumeInterruptedRenders(log: FastifyBaseLogger): Promise<void> {
  const rows = await dataDb.update(schema.renders).set({ status: "queued", progress: 0 }).where(inArray(schema.renders.status, ["running", "queued"])).returning({ id: schema.renders.id });
  for (const row of rows) await enqueue("render.run", { renderId: row.id });
  if (rows.length) log.warn({ renders: rows.map((r) => r.id) }, "resumed renders interrupted by a restart");
}

import type { FastifyBaseLogger } from "fastify";
import { inArray } from "drizzle-orm";
import { dataDb, schema } from "../db";
import { runPlan } from "../services/plan";
import { defineJob, enqueue } from "./queue";

defineJob("plan.run", 2, async ({ planId }, log) => {
  const started = Date.now();
  await runPlan(planId);
  log.info({ planId, ms: Date.now() - started }, "month of posts written");
});

/** Plans cut off by a restart go on where they were: finished ideas and creations are saved one by one. */
export async function resumeInterruptedPlans(log: FastifyBaseLogger): Promise<void> {
  const rows = await dataDb.update(schema.contentPlans).set({ status: "queued" }).where(inArray(schema.contentPlans.status, ["running", "queued"])).returning({ id: schema.contentPlans.id });
  for (const row of rows) await enqueue("plan.run", { planId: row.id });
  if (rows.length) log.warn({ plans: rows.map((r) => r.id) }, "resumed plans interrupted by a restart");
}

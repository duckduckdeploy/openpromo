ALTER TABLE "creations" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- Keep the newest active render of each creation, so the index below can be made.
UPDATE "renders" SET "status" = 'failed', "error" = 'Replaced by a newer render.', "finished_at" = now()
WHERE "status" in ('queued', 'running') AND EXISTS (
  SELECT 1 FROM "renders" "newer" WHERE "newer"."creation_id" = "renders"."creation_id" AND "newer"."status" in ('queued', 'running')
  AND ("newer"."created_at", "newer"."id") > ("renders"."created_at", "renders"."id")
);--> statement-breakpoint
CREATE UNIQUE INDEX "renders_active_idx" ON "renders" USING btree ("creation_id") WHERE "renders"."status" in ('queued', 'running');
ALTER TABLE "creations" ADD COLUMN "planned_for" text;--> statement-breakpoint
CREATE INDEX "creations_planned_idx" ON "creations" USING btree ("project_id","planned_for");
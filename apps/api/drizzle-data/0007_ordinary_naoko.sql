CREATE TABLE "content_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"days" text[] NOT NULL,
	"types" text[] DEFAULT '{}' NOT NULL,
	"channel" text,
	"notes" text DEFAULT '' NOT NULL,
	"max_usd" double precision NOT NULL,
	"spent_usd" double precision DEFAULT 0 NOT NULL,
	"reserved_usd" double precision DEFAULT 0 NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ideas" ADD COLUMN "plan_id" uuid;--> statement-breakpoint
ALTER TABLE "content_plans" ADD CONSTRAINT "content_plans_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_plans_project_idx" ON "content_plans" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "content_plans_active_idx" ON "content_plans" USING btree ("project_id") WHERE "content_plans"."status" in ('queued', 'running');
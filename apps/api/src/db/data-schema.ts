/**
 * The project database: brand profiles, assets, ideas, creations and renders, kept apart from
 * accounts and billing (core-schema.ts). Users live in the core database, so the userId columns
 * here carry no foreign key: anything that deletes a user must delete the user's projects and
 * cache rows here too. Files themselves live on disk under MEDIA_DIR (lib/media-store.ts); rows
 * hold their paths.
 */
import { relations, sql } from "drizzle-orm";
import { boolean, doublePrecision, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import type { BrandProfile, CreationSpec, CreationType, IdeaGoal, MediaFormat, Country, WeeklyOffer } from "@openpromo/shared";
import { createdAt, updatedAt } from "./columns";

export const apiCache = pgTable(
  "api_cache",
  {
    userId: text("user_id").notNull(),
    key: text("key").notNull(),
    payload: jsonb("payload").notNull(),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] }), index("api_cache_expiry_idx").on(t.expiresAt)],
);

// ── Projects and their brand profile ───────────────────────────────────────

export type BrandStatus = "new" | "ingesting" | "ready" | "failed";

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    // The website the project is about: the start page of the ingest.
    url: text("url").notNull(),
    domain: text("domain").notNull(),
    language: text("language").notNull().default("en"),
    // What the ingest found, merged with the user's edits. Edited fields are listed in
    // brand.edited, so a later ingest leaves them alone.
    brand: jsonb("brand").$type<BrandProfile | null>(),
    brandStatus: text("brand_status").$type<BrandStatus>().notNull().default("new"),
    brandError: text("brand_error"),
    // Progress of a running ingest, for the UI: a step label and 0–100.
    brandProgress: jsonb("brand_progress").$type<{ step: string; percent: number } | null>(),
    brandUpdatedAt: timestamp("brand_updated_at", { withTimezone: true }),
    // Free-form notes shared with agents over MCP (goals, campaigns, things to avoid).
    context: jsonb("context").$type<Record<string, unknown>>().notNull().default({}),
    // Where its customers are, for holidays and other dates. Null: no dates are suggested.
    country: text("country").$type<Country>(),
    weeklyOffer: jsonb("weekly_offer").$type<WeeklyOffer | null>(),
    // The most this project may spend in a month, within the account's own limit. Null: no limit of its own.
    monthlyBudgetUsd: doublePrecision("monthly_budget_usd"),
    // The business on Google Maps, once the user has pointed it out.
    googlePlace: jsonb("google_place").$type<{ id: string; name: string; rating: number | null; total: number | null; readAt: string } | null>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("projects_user_idx").on(t.userId)],
);

/** What someone invited to a project may do. The owner is projects.userId. */
export type MemberRole = "editor" | "viewer";

export const projectMembers = pgTable(
  "project_members",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // In the core database, so there is no reference; deleting an account removes its rows here.
    userId: text("user_id").notNull(),
    role: text("role").$type<MemberRole>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("project_members_idx").on(t.projectId, t.userId), index("project_members_user_idx").on(t.userId)],
);

/** Invitations not used yet. Joining deletes the row, so each works once. */
export const projectInvites = pgTable(
  "project_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    role: text("role").$type<MemberRole>().notNull(),
    // Who it is meant for, as a note to the owner. The link is what counts.
    email: text("email"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("project_invites_project_idx").on(t.projectId)],
);

/** Where a project's finished posts are handed over for posting (services/posting.ts). One for each project. */
export const webhooks = pgTable("webhooks", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  // Signs every message. Encrypted (lib/crypto.ts): it is shown to the owner again.
  secret: text("secret").notNull(),
  // "HH:MM" in the time zone: from when a day's posts are sent.
  time: text("time").notNull(),
  timezone: text("timezone").notNull(),
  // Also hold back posts no client was asked about.
  onlyApproved: boolean("only_approved").notNull().default(false),
  // Nothing planned before this day is sent.
  startsOn: text("starts_on").notNull(),
  createdAt: createdAt(),
});

export type DeliveryStatus = "pending" | "sent" | "failed";

export const deliveries = pgTable(
  "deliveries",
  {
    // Also the message's id, so a receiver can drop a repeat.
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    creationId: uuid("creation_id")
      .notNull()
      .references(() => creations.id, { onDelete: "cascade" }),
    status: text("status").$type<DeliveryStatus>().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    error: text("error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("deliveries_creation_idx").on(t.creationId), index("deliveries_project_idx").on(t.projectId, t.createdAt), index("deliveries_waiting_idx").on(t.status, t.nextAttemptAt)],
);

/** Pages read during the ingest: the text that selling points and on-screen claims are checked against. */
export const brandPages = pgTable(
  "brand_pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    title: text("title"),
    markdown: text("markdown").notNull().default(""),
    screenshotAssetId: uuid("screenshot_asset_id"),
    fetchedAt: createdAt(),
  },
  (t) => [index("brand_pages_project_idx").on(t.projectId)],
);

/** Good Google reviews, for posts that quote them. */
export const reviews = pgTable(
  "reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // Google's id of the review.
    sourceId: text("source_id").notNull(),
    rating: integer("rating").notNull(),
    text: text("text").notNull(),
    // First name and initial only.
    author: text("author").notNull(),
    url: text("url"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("reviews_source_idx").on(t.projectId, t.sourceId)],
);

// ── Assets: every file a project has ───────────────────────────────────────

export type AssetKind = "image" | "video" | "audio" | "document";
/** Where the file came from. */
export type AssetSource = "website" | "upload" | "generated" | "render";
/** What it is for; drives where the library shows it and what tools offer it for. */
export type AssetRole =
  | "logo"
  | "screenshot"
  | "product"
  | "photo"
  | "background"
  | "broll"
  | "voice"
  | "music"
  | "output"
  | "poster"
  | "captions";

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").$type<AssetKind>().notNull(),
    source: text("source").$type<AssetSource>().notNull(),
    role: text("role").$type<AssetRole>().notNull(),
    name: text("name").notNull(),
    // Relative to MEDIA_DIR, e.g. "<projectId>/<assetId>.webp".
    path: text("path").notNull(),
    mime: text("mime").notNull(),
    bytes: integer("bytes").notNull().default(0),
    width: integer("width"),
    height: integer("height"),
    durationMs: integer("duration_ms"),
    // For generated files: the model and prompt, so a result can be explained and re-made.
    model: text("model"),
    prompt: text("prompt"),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    // The page an asset was taken from, alt text, colours, word timings for voice…
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    creationId: uuid("creation_id"),
    createdAt: createdAt(),
  },
  (t) => [index("assets_project_idx").on(t.projectId, t.role), index("assets_creation_idx").on(t.creationId)],
);

// ── Ideas ──────────────────────────────────────────────────────────────────

export type IdeaStatus = "new" | "used" | "archived";

export const ideas = pgTable(
  "ideas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    goal: text("goal").$type<IdeaGoal>().notNull(),
    channel: text("channel").notNull(),
    // What the idea is best made as.
    type: text("type").$type<CreationType>().notNull(),
    title: text("title").notNull(),
    hook: text("hook").notNull(),
    body: text("body").notNull().default(""),
    caption: text("caption").notNull().default(""),
    hashtags: text("hashtags").array().notNull().default([]),
    cta: text("cta"),
    // Selling points (by id in brand.positioning) the idea rests on.
    pointIds: text("point_ids").array().notNull().default([]),
    status: text("status").$type<IdeaStatus>().notNull().default("new"),
    // Optional slot on the content calendar (a date, no time).
    plannedFor: text("planned_for"),
    // The run of "Make a month" it came from.
    planId: uuid("plan_id"),
    createdAt: createdAt(),
  },
  (t) => [index("ideas_project_idx").on(t.projectId, t.createdAt)],
);

// ── Creations: one image, carousel, reel, promo video or tutorial ─────────

export type CreationStatus = "draft" | "generating" | "ready" | "rendering" | "done" | "failed";

export const creations = pgTable(
  "creations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    ideaId: uuid("idea_id"),
    type: text("type").$type<CreationType>().notNull(),
    title: text("title").notNull(),
    format: text("format").$type<MediaFormat>().notNull(),
    // The source of truth: scenes or slides with text, layout, assets, timing and audio. Renders
    // are made from it; editing a scene and rendering again never re-runs the rest.
    spec: jsonb("spec").$type<CreationSpec>().notNull(),
    // Goes up with every change to the spec, title or caption (people, chat and renders all make
    // them), so an edit made from an older copy is refused instead of undoing the others.
    revision: integer("revision").notNull().default(1),
    // The last run of the checks (contrast, overflow, reading time, grounding).
    checks: jsonb("checks").$type<Array<{ id: string; level: "error" | "warning"; message: string; target?: string }>>().notNull().default([]),
    caption: text("caption").notNull().default(""),
    // The day it is to be posted (YYYY-MM-DD). Not part of the work itself: moving it is no edit.
    plannedFor: text("planned_for"),
    status: text("status").$type<CreationStatus>().notNull().default("draft"),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("creations_project_idx").on(t.projectId, t.type, t.createdAt), index("creations_planned_idx").on(t.projectId, t.plannedFor)],
);

// ── AI media jobs at HybridAPI (images, clips, voice, music) ─────────────────

export type MediaJobStatus = "queued" | "running" | "done" | "failed";

/**
 * One HybridAPI media generation. Kept so a restart can pick up a job that HybridAPI is still working
 * on, rather than paying for it twice.
 */
export const mediaJobs = pgTable(
  "media_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    creationId: uuid("creation_id"),
    // Where in the creation the result goes (a scene or slide id and layer).
    target: text("target"),
    kind: text("kind").$type<AssetKind>().notNull(),
    role: text("role").$type<AssetRole>().notNull(),
    model: text("model").notNull(),
    prompt: text("prompt").notNull(),
    params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
    // Same model, prompt and params: the earlier asset is reused instead of paying again.
    cacheKey: text("cache_key").notNull(),
    yepJobId: text("yep_job_id"),
    status: text("status").$type<MediaJobStatus>().notNull().default("queued"),
    assetId: uuid("asset_id"),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    error: text("error"),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("media_jobs_project_idx").on(t.projectId, t.createdAt),
    index("media_jobs_cache_idx").on(t.projectId, t.cacheKey),
    index("media_jobs_status_idx").on(t.status),
  ],
);

// ── Renders ────────────────────────────────────────────────────────────────

export type RenderStatus = "queued" | "running" | "done" | "failed";

export const renders = pgTable(
  "renders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    creationId: uuid("creation_id")
      .notNull()
      .references(() => creations.id, { onDelete: "cascade" }),
    format: text("format").$type<MediaFormat>().notNull(),
    // Sizes still to be made after this one. Each finished render starts the next, so a creation
    // has one active render at a time and its pictures are made, and paid for, once.
    nextFormats: text("next_formats").array().$type<MediaFormat[]>().notNull().default([]),
    quality: text("quality").$type<"draft" | "final">().notNull().default("final"),
    status: text("status").$type<RenderStatus>().notNull().default("queued"),
    progress: integer("progress").notNull().default(0),
    // Outputs: the media (or several, for a carousel), the poster frame and captions.
    outputAssetIds: uuid("output_asset_ids").array().notNull().default([]),
    posterAssetId: uuid("poster_asset_id"),
    captionsAssetId: uuid("captions_asset_id"),
    // md5 of the spec it was made from. An export leaves out files of an earlier version.
    specHash: text("spec_hash"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("renders_creation_idx").on(t.creationId, t.createdAt),
    index("renders_status_idx").on(t.status),
    // One active render per creation, whatever arrives at the same moment.
    uniqueIndex("renders_active_idx").on(t.creationId).where(sql`${t.status} in ('queued', 'running')`),
  ],
);

export const projectsRelations = relations(projects, ({ many }) => ({
  pages: many(brandPages),
  assets: many(assets),
  ideas: many(ideas),
  creations: many(creations),
}));

export const creationsRelations = relations(creations, ({ one, many }) => ({
  project: one(projects, { fields: [creations.projectId], references: [projects.id] }),
  renders: many(renders),
}));

// ── A month of posts, written in the background within an approved price ─────
export const contentPlans = pgTable(
  "content_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    status: text("status").$type<"queued" | "running" | "done" | "stopped" | "failed">().notNull().default("queued"),
    // One post a day on these days.
    days: text("days").array().notNull(),
    types: text("types").array().$type<CreationType[]>().notNull().default([]),
    channel: text("channel"),
    notes: text("notes").notNull().default(""),
    // The user approved spending up to this; nothing is started that could go over it.
    maxUsd: doublePrecision("max_usd").notNull(),
    spentUsd: doublePrecision("spent_usd").notNull().default(0),
    // Set aside for calls that are running, or that ended without telling their price.
    reservedUsd: doublePrecision("reserved_usd").notNull().default(0),
    error: text("error"),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("content_plans_project_idx").on(t.projectId, t.createdAt),
    uniqueIndex("content_plans_active_idx").on(t.projectId).where(sql`${t.status} in ('queued', 'running')`),
  ],
);

// ── Client approval: a page without an account, and the client's answer to each post ──
export const approvalLinks = pgTable(
  "approval_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("approval_links_project_idx").on(t.projectId, t.createdAt)],
);

export const approvalItems = pgTable(
  "approval_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    linkId: uuid("link_id")
      .notNull()
      .references(() => approvalLinks.id, { onDelete: "cascade" }),
    creationId: uuid("creation_id")
      .notNull()
      .references(() => creations.id, { onDelete: "cascade" }),
    status: text("status").$type<"waiting" | "approved" | "changes">().notNull().default("waiting"),
    comment: text("comment").notNull().default(""),
    reviewer: text("reviewer").notNull().default(""),
    // The scenes and caption the answer was given on (services/approvals.ts).
    version: text("version"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("approval_items_link_idx").on(t.linkId, t.creationId), index("approval_items_creation_idx").on(t.creationId)],
);

export const rendersRelations = relations(renders, ({ one }) => ({
  creation: one(creations, { fields: [renders.creationId], references: [creations.id] }),
}));

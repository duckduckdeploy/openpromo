"use client";

import type { BrandProfile, CreationSpec, CreationType, IdeaGoal, MediaFormat, Country, Occasion, WeeklyOffer } from "@openpromo/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "./api";
import type { Me } from "./auth";

export type BrandStatus = "new" | "ingesting" | "ready" | "failed";

/** What you may do in a project. */
export type Role = "owner" | "editor" | "viewer";

export type ProjectSummary = {
  id: string;
  role: Role;
  name: string;
  url: string;
  domain: string;
  brandStatus: BrandStatus;
  tagline: string | null;
  colors: { primary: string; background: string; text: string } | null;
  logoAssetId: string | null;
  createdAt: string;
};

export type Project = {
  id: string;
  role: Role;
  name: string;
  url: string;
  domain: string;
  language: string;
  brand: BrandProfile | null;
  brandStatus: BrandStatus;
  brandError: string | null;
  brandProgress: { step: string; percent: number } | null;
  brandUpdatedAt: string | null;
  context: Record<string, unknown>;
  createdAt: string;
};

export type Asset = {
  id: string;
  projectId: string;
  kind: "image" | "video" | "audio" | "document";
  source: "website" | "upload" | "generated" | "render";
  role: string;
  name: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  model: string | null;
  prompt: string | null;
  costUsd: number;
  meta: Record<string, unknown>;
  creationId: string | null;
  createdAt: string;
};

export type BrandPage = { id: string; url: string; title: string | null; markdown: string; fetchedAt: string };

export type Idea = {
  id: string;
  goal: IdeaGoal;
  channel: string;
  type: CreationType;
  title: string;
  hook: string;
  body: string;
  caption: string;
  hashtags: string[];
  cta: string | null;
  pointIds: string[];
  status: "new" | "used" | "archived";
  plannedFor: string | null;
  createdAt: string;
};

export type Check = { id: string; level: "error" | "warning"; message: string; target?: string };

export type Render = {
  id: string;
  creationId: string;
  format: MediaFormat;
  /** Sizes that follow when this one is done. */
  nextFormats: MediaFormat[];
  quality: "draft" | "final";
  status: "queued" | "running" | "done" | "failed";
  progress: number;
  outputAssetIds: string[];
  posterAssetId: string | null;
  captionsAssetId: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
};

export type CreationStatus = "draft" | "generating" | "ready" | "rendering" | "done" | "failed";

export type Creation = {
  id: string;
  projectId: string;
  ideaId: string | null;
  type: CreationType;
  title: string;
  format: MediaFormat;
  spec: CreationSpec;
  /** Goes up with every change; sent back with an edit so an older copy cannot overwrite a newer one. */
  revision: number;
  checks: Check[];
  caption: string;
  /** The day it is to be posted (YYYY-MM-DD). */
  plannedFor: string | null;
  status: CreationStatus;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CreationDetail = Creation & {
  renders: Render[];
  /** What the client said, when the creation is on an approval page. */
  approval: { status: ApprovalStatus; comment: string; reviewer: string; decidedAt: string | null } | null;
};

export type CreationListItem = Creation & {
  latestRender: { id: string; status: Render["status"]; progress: number; posterAssetId: string | null; outputAssetIds: string[]; format: MediaFormat } | null;
};

export const assetUrl = (id: string | null | undefined, download = false) => (id ? `/api/assets/${id}/file${download ? "?download=1" : ""}` : undefined);

export const useMe = () => useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/me"), staleTime: 60_000 });

export const useProjects = () =>
  useQuery({
    queryKey: ["projects"],
    queryFn: () => api<ProjectSummary[]>("/projects"),
    refetchInterval: (query) => (query.state.data?.some((p) => p.brandStatus === "ingesting") ? 3000 : false),
  });

/** A project; polls while its website is being read. */
export const useProject = (projectId: string) =>
  useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api<Project>(`/projects/${projectId}`),
    refetchInterval: (query) => (query.state.data?.brandStatus === "ingesting" ? 2500 : false),
  });

export const useAssets = (projectId: string, role?: string) =>
  useQuery({ queryKey: ["assets", projectId, role ?? "all"], queryFn: () => api<Asset[]>(`/projects/${projectId}/assets`, { query: { role, limit: 500 } }) });

export const useBrandPages = (projectId: string) =>
  useQuery({ queryKey: ["pages", projectId], queryFn: () => api<BrandPage[]>(`/projects/${projectId}/pages`) });

export const useIdeas = (projectId: string) => useQuery({ queryKey: ["ideas", projectId], queryFn: () => api<Idea[]>(`/projects/${projectId}/ideas`) });

/** Creations of the given types; polls while any of them is rendering. */
export const useCreations = (projectId: string, types?: CreationType[]) =>
  useQuery({
    queryKey: ["creations", projectId],
    queryFn: () => api<CreationListItem[]>(`/projects/${projectId}/creations`),
    select: (rows) => (types ? rows.filter((r) => types.includes(r.type)) : rows),
    refetchInterval: (query) => (query.state.data?.some((c) => c.status === "rendering") ? 3000 : false),
  });

export type Review = { id: string; rating: number; text: string; quote: string; author: string; url: string | null; reviewedAt: string | null };
export type Reviews = { place: { id: string; name: string; rating: number | null; total: number | null; readAt: string } | null; reviews: Review[] };
export type Place = { id: string; name: string; address: string; rating: number | null; reviews: number; url: string | null; sameWebsite: boolean };

export const useReviews = (projectId: string) => useQuery({ queryKey: ["reviews", projectId], queryFn: () => api<Reviews>(`/projects/${projectId}/reviews`) });

/** A run of "Make a month". */
export type Plan = { id: string; status: "queued" | "running" | "done" | "stopped" | "failed"; total: number; written: number; spentUsd: number; maxUsd: number; error: string | null; createdAt: string };
export type PlanEstimate = { days: string[]; posts: number; usd: number; maxUsd: number };

export const planActive = (plan: Plan | null | undefined) => plan?.status === "queued" || plan?.status === "running";

export const usePlan = (projectId: string) =>
  useQuery({
    queryKey: ["plan", projectId],
    queryFn: () => api<{ latest: Plan | null }>(`/projects/${projectId}/plan`),
    refetchInterval: (query) => (planActive(query.state.data?.latest) ? 3000 : false),
  });

export type ApprovalStatus = "waiting" | "approved" | "changes";

/** A page where the client answers, with what they said about each post. */
export type ApprovalLink = {
  id: string;
  title: string;
  url: string;
  expiresAt: string;
  createdAt: string;
  posts: { creationId: string; title: string; date: string | null; status: ApprovalStatus; comment: string; reviewer: string; decidedAt: string | null }[];
};

export const useApprovals = (projectId: string) => useQuery({ queryKey: ["approvals", projectId], queryFn: () => api<ApprovalLink[]>(`/projects/${projectId}/approvals`) });

/** A post on the calendar: a creation, or an idea nothing has been made from yet. */
export type CalendarEntry = { id: string; title: string; type: CreationType; channel: string | null; plannedFor: string } & (
  | { kind: "creation"; status: CreationStatus; format: MediaFormat; caption: string; posterAssetId: string | null; approval: ApprovalStatus | null }
  | { kind: "idea" }
);

export type LocalDates = { country: Country | null; weeklyOffer: WeeklyOffer | null; occasions: Occasion[] };
export const useLocalDates = (projectId: string, from: string, to: string) =>
  useQuery({ queryKey: ["dates", projectId, from, to], queryFn: () => api<LocalDates>(`/projects/${projectId}/dates`, { query: { from, to } }), placeholderData: keepPreviousData });

export const useCalendar = (projectId: string, from: string, to: string) =>
  useQuery({
    queryKey: ["calendar", projectId, from, to],
    queryFn: () => api<CalendarEntry[]>(`/projects/${projectId}/calendar`, { query: { from, to } }),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.data?.some((e) => e.kind === "creation" && e.status === "rendering") ? 3000 : false),
  });

/** One creation with its renders; polls while a render is queued or running. */
export const useCreation = (creationId: string) =>
  useQuery({
    queryKey: ["creation", creationId],
    queryFn: () => api<CreationDetail>(`/creations/${creationId}`),
    refetchInterval: (query) => (query.state.data?.renders.some((r) => r.status === "queued" || r.status === "running") ? 2500 : false),
  });

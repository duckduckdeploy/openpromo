import { creationSpec, CREATION_TYPES, type BrandProfile, type CreationSpec, type SceneText } from "@openpromo/shared";
import { checkCreation, readingSeconds } from "@openpromo/render";
import { and, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { dataDb, schema } from "../db";
import { badRequest, conflict, notFound } from "../lib/errors";
import { getHybridApi } from "../lib/hybridapi";
import { pageTexts, readyBrand, type Creation, type Project } from "./creations";

/**
 * Google reviews, and posts made from them. The quotes are put in by code and never pass through an
 * AI model, so a post says word for word what the customer wrote.
 */

export type Review = typeof schema.reviews.$inferSelect;
export const REVIEW_POST_TYPES = ["image", "carousel", "reel"] as const;
export type ReviewPostType = (typeof REVIEW_POST_TYPES)[number];

/** What fits on screen: the limit of a scene's headline. */
export const MAX_QUOTE = 160;
const READ = 50;

export const tidy = (text: string) => text.replace(/\s+/g, " ").trim();

/** "Ana Maria Ruiz" → "Ana R.": enough to be believed, without showing a full name in an advert. */
export function shortName(author: string | undefined): string {
  const words = tidy(author ?? "").split(" ").filter(Boolean);
  if (!words.length) return "A customer";
  const last = words.length > 1 ? [...words.at(-1)!][0]! : "";
  return `${words[0]!.slice(0, 40)}${/\p{L}/u.test(last) ? ` ${last.toUpperCase()}.` : ""}`;
}

/** Whole sentences that fit on screen: the opening ones, as people say the main thing first, unless they are too short or too long to stand alone. */
export function excerpt(text: string): string {
  const all = tidy(text);
  if (all.length <= MAX_QUOTE) return all;
  const sentences = all.match(/.+?[.!?…]+(?=\s|$)|.+$/gu)!.map((s) => s.trim());
  let best = "";
  for (let from = 0; from < sentences.length; from++) {
    let run = "";
    for (const sentence of sentences.slice(from)) {
      const next = run ? `${run} ${sentence}` : sentence;
      if (next.length > MAX_QUOTE) break;
      run = next;
    }
    if (run.length >= 40) return run;
    if (run.length > best.length) best = run;
  }
  if (best.length >= 20) return best;
  const cut = all.slice(0, MAX_QUOTE - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1))}…`;
}

const host = (url: string | undefined) => {
  try {
    return new URL(url!).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** Looks the business up on Google Maps. One paid call ($0.07). */
export async function findPlaces(project: Project, query?: string) {
  const hybrid = await getHybridApi({ userId: project.userId, projectId: project.id, feature: "reviews" });
  const { data, costUsd } = await hybrid.maps.search({ query: query || project.brand?.identity.name || project.name, limit: 5, language: project.language });
  const own = project.domain.replace(/^www\./, "");
  const places = (data.results ?? []).map((p) => ({ id: p.id, name: p.name, address: p.address ?? "", rating: p.rating ?? null, reviews: p.userRatingCount ?? 0, url: p.googleMapsUrl ?? null, sameWebsite: host(p.website) === own }));
  return { places: places.sort((a, b) => Number(b.sameWebsite) - Number(a.sameWebsite)), costUsd };
}

/** Reads the best reviews of a place and keeps those with something to quote. One paid call (about $0.02). */
export async function readReviews(project: Project, placeId?: string) {
  const id = placeId ?? project.googlePlace?.id;
  if (!id) throw conflict("Find the business on Google first.");
  const hybrid = await getHybridApi({ userId: project.userId, projectId: project.id, feature: "reviews" });
  const { data, costUsd } = await hybrid.maps.reviews({ place_id: id, sort_by: "highest_rating", depth: READ, language: project.language });
  const { reviews } = schema;
  const rows = new Map(
    (data.reviews ?? [])
      .filter((r) => r.reviewId && r.rating >= 4 && tidy(r.text ?? "").length >= 15)
      .map((r) => {
        const at = new Date(r.timestamp ?? "");
        return [r.reviewId, { projectId: project.id, sourceId: r.reviewId, rating: Math.round(r.rating), text: tidy(r.text!).slice(0, 5000), author: shortName(r.author), url: r.reviewUrl ?? null, reviewedAt: Number.isNaN(at.getTime()) ? null : at }];
      }),
  );
  await dataDb.transaction(async (tx) => {
    // Reviews no longer on Google go; the others keep their id.
    await tx.delete(reviews).where(and(eq(reviews.projectId, project.id), rows.size ? notInArray(reviews.sourceId, [...rows.keys()]) : undefined));
    if (rows.size) {
      await tx
        .insert(reviews)
        .values([...rows.values()])
        .onConflictDoUpdate({ target: [reviews.projectId, reviews.sourceId], set: { rating: sql`excluded.rating`, text: sql`excluded.text`, author: sql`excluded.author`, url: sql`excluded.url`, reviewedAt: sql`excluded.reviewed_at` } });
    }
    await tx
      .update(schema.projects)
      .set({ googlePlace: { id, name: data.name ?? project.googlePlace?.name ?? project.name, rating: data.rating ?? null, total: data.totalReviews ?? null, readAt: new Date().toISOString() } })
      .where(eq(schema.projects.id, project.id));
  });
  return { costUsd };
}

export async function savedReviews(project: Project) {
  const rows = await dataDb.select().from(schema.reviews).where(eq(schema.reviews.projectId, project.id)).orderBy(desc(schema.reviews.reviewedAt));
  return { place: project.googlePlace, reviews: rows.map(({ id, rating, text, author, url, reviewedAt }) => ({ id, rating, text, author, url, reviewedAt, quote: excerpt(text) })) };
}

type Quote = { text: string; by: string };
type Written = { layout: "statement" | "quote" | "cta"; text: Partial<SceneText>; narration: string };

/** The scenes: one quote for an image; an opening, the quotes and a call to action for the rest. */
export function reviewSpec(type: ReviewPostType, quotes: Quote[], brand: BrandProfile): CreationSpec {
  const video = type === "reel";
  const quoted = quotes.map((q) => ({ layout: "quote" as const, text: { headline: q.text, attribution: q.by }, narration: video ? q.text : "" }));
  const cta = brand.positioning.ctas[0] ?? "";
  const scenes: Written[] =
    type === "image"
      ? quoted
      : [
          { layout: "statement" as const, text: { headline: `What people say about ${brand.identity.name}` }, narration: video ? `Here is what people say about ${brand.identity.name}.` : "" },
          ...quoted,
          { layout: "cta" as const, text: { headline: brand.identity.tagline || brand.identity.name, cta }, narration: video ? cta : "" },
        ];
  return creationSpec.parse({
    style: "clean",
    scenes: scenes.map((s, i) => {
      const spoken = s.narration.split(/\s+/).filter(Boolean).length;
      const text = { eyebrow: "", headline: "", body: "", stat: "", bullets: [], cta: "", attribution: "", ...s.text };
      return { id: `s${i + 1}`, ...s, durationMs: video ? Math.round(Math.min(20, Math.max(2, readingSeconds({ text }), spoken / 2.6 + 0.5)) * 1000) : 3000 };
    }),
    audio: { voice: { enabled: video }, music: { prompt: video ? "warm, upbeat acoustic pop, light percussion, 100 bpm" : "" } },
    // The quote is on screen in full already.
    captions: "none",
    posterSceneId: type === "image" ? "s1" : "s2",
  });
}

/** Makes a post from reviews. Free: nothing is written by AI. */
export async function createReviewPost(project: Project, input: { type: ReviewPostType; reviews: { id: string; quote?: string }[] }): Promise<Creation> {
  const brand = readyBrand(project);
  const ids = input.reviews.map((r) => r.id);
  if (new Set(ids).size !== ids.length) throw badRequest("Choose each review once.");
  if (input.type === "image" && ids.length !== 1) throw badRequest("An image shows one review. Make a carousel or a reel for more.");
  const rows = await dataDb.select().from(schema.reviews).where(and(eq(schema.reviews.projectId, project.id), inArray(schema.reviews.id, ids)));
  const quotes = input.reviews.map(({ id, quote }) => {
    const review = rows.find((r) => r.id === id);
    if (!review) throw notFound("Review");
    const words = quote === undefined ? excerpt(review.text) : tidy(quote);
    if (quote !== undefined && (!words || !review.text.includes(words))) throw badRequest("A quote must be word for word from the review.");
    return { text: words, by: `${review.author}, ${review.rating} stars on Google` };
  });
  const spec = reviewSpec(input.type, quotes, brand);
  const caption = [...quotes.map((q) => `“${q.text}” — ${q.by}`), brand.positioning.ctas[0] ?? ""].filter(Boolean).join("\n\n");
  const title = quotes.length === 1 ? `Review: ${quotes[0]!.by.split(",")[0]}` : `${quotes.length} reviews`;
  const checks = checkCreation({ type: input.type, spec, brand, pages: await pageTexts(project.id), caption });
  const [creation] = await dataDb
    .insert(schema.creations)
    .values({ projectId: project.id, type: input.type, title, format: CREATION_TYPES[input.type].formats[0]!, spec, checks, caption, status: "ready" })
    .returning();
  return creation!;
}

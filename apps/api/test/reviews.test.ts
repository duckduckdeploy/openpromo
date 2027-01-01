import { creationSpec } from "@openpromo/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dataDb, schema } from "../src/db";
import { excerpt, shortName } from "../src/services/reviews";
import { brandedProject } from "./branded";
import { readyUser } from "./client";
import { harness } from "./harness";

const LONG = "We have ordered the bread subscription for 3 years and it has never once been late. My kids fight over the heel of the loaf every single Saturday morning, and the staff know us all by name. Parking can be tricky on weekends.";

async function withReviews() {
  const { api, project } = await brandedProject();
  await dataDb.update(schema.projects).set({ domain: "crumbandco.example" }).where(eq(schema.projects.id, project.id));
  const places = await api.ok("POST", `/projects/${project.id}/reviews/find`, {});
  const read = await api.ok("POST", `/projects/${project.id}/reviews/refresh`, { placeId: places[0].id });
  return { api, project, places, read };
}

describe("reviews into posts", () => {
  it("shortens names and takes whole sentences that fit on screen", () => {
    expect(["Ana Maria Ruiz", "Priya", "", "Zoë Å", "Bob 7"].map(shortName)).toEqual(["Ana R.", "Priya", "A customer", "Zoë Å.", "Bob"]);
    expect(excerpt("Short  and\nsweet")).toBe("Short and sweet");
    expect(excerpt(LONG)).toBe("We have ordered the bread subscription for 3 years and it has never once been late.");
    const second = `${"A very long opening ".repeat(10)}. The rye is the best I have had in Texas.`;
    expect(excerpt(second)).toBe("The rye is the best I have had in Texas.");
    expect(excerpt("word ".repeat(80))).toMatch(/word…$/);
  });

  it("finds the business, reads its reviews and keeps the ones worth quoting", async () => {
    const { api, project, places, read } = await withReviews();
    expect(places.map((p: any) => [p.name, p.sameWebsite])).toEqual([["Crumb & Co", true], ["Another Bakery", false]]);
    expect(read.place).toMatchObject({ id: "ChIJfakeCrumbPlace01", rating: 4.8, total: 214 });
    expect(read.reviews.map((r: any) => [r.author, r.rating])).toEqual([["Ana R.", 5], ["Scott D.", 5], ["Priya", 4]]);
    expect(JSON.stringify(read)).not.toContain("Ruiz");

    // Reading again needs no place, keeps the ids, and drops what is no longer there.
    await dataDb.insert(schema.reviews).values({ projectId: project.id, sourceId: "gone", rating: 5, text: "Deleted from Google", author: "X" });
    const again = await api.ok("POST", `/projects/${project.id}/reviews/refresh`, {});
    expect(again.reviews.map((r: any) => r.id)).toEqual(read.reviews.map((r: any) => r.id));
    const usage = await api.ok("GET", "/usage");
    expect(usage.byProject.find((p: any) => p.projectId === project.id || p.id === project.id)).toBeTruthy();
  });

  it("makes posts that quote word for word, without paying for writing", async () => {
    const { api, project, read } = await withReviews();
    const [ana, scott, priya] = read.reviews;
    const calls = harness.fake.requests.length;
    const post = (type: string, reviews: object[]) => api.post(`/projects/${project.id}/reviews/post`, { type, reviews });

    const image = (await post("image", [{ id: ana.id }])).body.data;
    expect(image.spec.scenes).toMatchObject([{ layout: "quote", text: { headline: "The best sourdough in Austin. Still warm at 7am!", attribution: "Ana R., 5 stars on Google" } }]);
    expect(image.checks).toEqual([]);

    const reel = (await post("reel", [{ id: scott.id, quote: "the staff know us all by name" }, { id: priya.id }])).body.data;
    expect(reel.spec.scenes.map((s: any) => s.layout)).toEqual(["statement", "quote", "quote", "cta"]);
    expect(reel.spec.scenes[1]).toMatchObject({ text: { headline: "the staff know us all by name" }, narration: "the staff know us all by name" });
    expect(reel.checks).toEqual([]);
    expect((await post("carousel", [{ id: ana.id }, { id: scott.id }, { id: priya.id }])).status).toBe(201);
    expect(harness.fake.requests).toHaveLength(calls);

    expect((await post("image", [{ id: ana.id, quote: "The best sourdough in Texas." }])).status).toBe(400);
    expect((await post("image", [{ id: ana.id }, { id: priya.id }])).status).toBe(400);
    expect((await post("reel", [{ id: ana.id }, { id: ana.id }])).status).toBe(400);

    // Words changed afterwards are pointed out.
    const spec = creationSpec.parse(image.spec);
    spec.scenes[0]!.text.headline = "The best sourdough in Texas.";
    const edited = await api.ok("PUT", `/creations/${image.id}`, { spec });
    expect(edited.checks.map((c: any) => c.id)).toContain("quote-unverified");
  });

  it("asks for the business first, and is private to the project's owner", async () => {
    const { project, read } = await withReviews();
    const other = await readyUser();
    expect((await other.api.post(`/projects/${other.project.id}/reviews/refresh`, {})).status).toBe(409);
    expect((await other.api.get(`/projects/${project.id}/reviews`)).status).toBe(404);
    const { api, project: mine } = await brandedProject();
    expect((await api.post(`/projects/${mine.id}/reviews/post`, { type: "image", reviews: [{ id: read.reviews[0].id }] })).status).toBe(404);
  });
});

import { brandProfile } from "@openpromo/shared";
import { eq } from "drizzle-orm";
import { dataDb, schema } from "../src/db";
import { readyUser } from "./client";
import { harness } from "./harness";

const log = { info: () => {}, warn: () => {}, error: () => {} };

export const BRAND = brandProfile.parse({
  identity: { name: "Crumb & Co", tagline: "Sourdough baked before sunrise", description: "A sourdough bakery in Austin.", url: "https://crumbandco.example" },
  audience: {},
  positioning: {
    points: [
      { id: "p1", title: "Baked before 6am", detail: "Every loaf is baked before 6am.", kind: "benefit", source: { quote: "baked before 6am, every day", url: "https://crumbandco.example/" } },
      { id: "p2", title: "Bread subscription", detail: "A loaf a week for $36 a month.", kind: "offer", source: null },
    ],
    ctas: ["Order for pickup"],
  },
  voice: { sampleLines: ["Bread worth waking up for."] },
  visual: {
    colors: { background: "#fffaf3", text: "#2b1d12", primary: "#c2410c", onPrimary: "#ffffff", accent: "#1d4ed8", muted: "#7c6a5a" },
    fonts: { heading: { family: "Fraunces", google: true }, body: { family: "Work Sans", google: true } },
  },
});

/** A user with a project whose brand profile is ready (no website read needed). */
export async function brandedProject() {
  const user = await readyUser();
  await dataDb.update(schema.projects).set({ brand: BRAND, brandStatus: "ready" }).where(eq(schema.projects.id, user.project.id));
  return user;
}

export async function runQueued(name: string) {
  if (!harness.jobs.has(name)) await import(name === "render.run" ? "../src/jobs/render" : "../src/jobs/brand");
  const job = [...harness.enqueued].reverse().find((j) => j.name === name)!;
  await harness.jobs.get(name)!(job.data, log);
}

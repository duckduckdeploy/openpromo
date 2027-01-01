import { addDays, dayName, type Occasion, occasionsBetween, offerRuns } from "@openpromo/shared";
import type { Project } from "./creations";

/** How many days before an occasion a post about it may go out. */
const LEAD = 6;

/** What tells a project's trade: its category, description and products. */
const about = ({ brand }: Project) => (brand ? [brand.identity.category, brand.identity.description, ...brand.products.map((p) => p.name)].join(". ") : "");

/** The occasions between two days for the project's country and trade. None until a country is set. */
export const occasionsOf = (project: Project, from: string, to: string): Occasion[] => (project.country ? occasionsBetween(project.country, from, to, about(project)) : []);

export const occasionBrief = (o: Occasion, day: string) => `${o.name} is on ${dayName(o.date)}${day < o.date ? ", so this post comes before it" : ""}. Make the post about it if that suits the business; otherwise write a normal idea.`;

/**
 * What the post of each day is about, if anything: the weekly offer on its weekday, and an occasion on
 * the last other day up to a week before it.
 */
export function dayBriefs(project: Project, days: string[]): Map<string, string> {
  const briefs = new Map<string, string>();
  const sorted = [...days].sort();
  if (!sorted.length) return briefs;
  const offer = project.weeklyOffer;
  if (offer) for (const day of sorted) if (offerRuns(offer, day)) briefs.set(day, `This is the day of the weekly offer: ${offer.text}. Make the post about it, in a new way each week.`);
  for (const occasion of occasionsOf(project, sorted[0]!, addDays(sorted.at(-1)!, LEAD))) {
    const day = sorted.findLast((d) => d <= occasion.date && d >= addDays(occasion.date, -LEAD) && !briefs.has(d));
    if (day) briefs.set(day, occasionBrief(occasion, day));
  }
  return briefs;
}

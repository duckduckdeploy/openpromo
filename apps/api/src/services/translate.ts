import { checkCreation, readingSeconds } from "@openpromo/render";
import { CREATION_TYPES, creationSpec, LANGUAGES, sayAgain, speakerOf, type CreationSpec, type Language } from "@openpromo/shared";
import type { HybridApi } from "@openpromo/hybridapi";
import { z } from "zod";
import { dataDb, schema } from "../db";
import { chatJson, TEXT_MODELS } from "../lib/ai";
import { AppError } from "../lib/errors";
import { getHybridApi } from "../lib/hybridapi";
import { pageTexts, readyBrand, type Creation, type Project } from "./creations";

/**
 * The same creation in another language: a copy with its words translated in one writing call. The
 * pictures, clips and music are the ones already paid for; only the voiceover is made again.
 */

/** Every text a viewer reads or hears, with the most it may hold. */
type Part = { id: string; text: string; max: number; put: (text: string) => void };

function partsOf(spec: CreationSpec, meta: { title: string; caption: string }): Part[] {
  const parts: Part[] = [
    { id: "title", text: meta.title, max: 120, put: (t) => void (meta.title = t) },
    { id: "caption", text: meta.caption, max: 4000, put: (t) => void (meta.caption = t) },
  ];
  const limits = { eyebrow: 60, headline: 160, body: 400, stat: 24, cta: 60, attribution: 120 } as const;
  for (const scene of spec.scenes) {
    for (const [key, max] of Object.entries(limits) as [keyof typeof limits, number][]) parts.push({ id: `${scene.id}.${key}`, text: scene.text[key], max, put: (t) => void (scene.text[key] = t) });
    scene.text.bullets.forEach((text, i) => parts.push({ id: `${scene.id}.bullet${i + 1}`, text, max: 90, put: (t) => void (scene.text.bullets[i] = t) }));
    for (const key of ["narration", "dialogue"] as const) parts.push({ id: `${scene.id}.${key}`, text: scene[key], max: 600, put: (t) => void (scene[key] = t) });
  }
  return parts.filter((p) => p.text.trim());
}

const answer = z.object({
  parts: z.array(z.object({ id: z.string(), text: z.string() })),
  emphasis: z.array(z.object({ scene: z.string().describe("The scene id, such as s1"), words: z.array(z.string()).describe("1 or 2 key words copied exactly from that scene's translated narration or dialogue") })),
});

export async function translateSpec(hybrid: HybridApi, input: { spec: CreationSpec; title: string; caption: string; language: Language; brandName: string; tone: string }): Promise<{ spec: CreationSpec; title: string; caption: string; costUsd: number }> {
  const spec = structuredClone(input.spec);
  const meta = { title: input.title, caption: input.caption };
  const parts = partsOf(spec, meta);
  const language = LANGUAGES[input.language];
  const { data, costUsd } = await chatJson(hybrid, {
    model: TEXT_MODELS.write,
    system: `You translate short marketing posts and video scripts into ${language}, the way a native copywriter would say it.

Rules:
- Translate every part and return it under the same id. Nothing added, nothing left out.
- Keep every number, price and date the same. Keep brand, product and people's names, web addresses and @handles as they are.
- A customer's quote keeps its exact meaning: do not make it stronger.
- Stay close to the original length, never longer than the part's "max" characters. It has to fit on screen, and narration has to be said in the same time.
- narration and dialogue are spoken aloud: natural spoken ${language}.
- Hashtags: the ones people use in ${language}.`,
    user: `The business is ${input.brandName}; its voice is ${input.tone}.\n\nPARTS:\n${JSON.stringify(parts.map(({ id, text, max }) => ({ id, text, max })))}`,
    schema: answer,
    name: "translation",
    temperature: 0.3,
    maxTokens: 12000,
  });
  const translated = new Map(data.parts.map((p) => [p.id, p.text.trim()]));
  if (parts.some((p) => !translated.get(p.id) || translated.get(p.id)!.length > p.max)) throw new AppError(502, "ai_bad_output", "The translation came back incomplete or too long. Try again.");
  for (const part of parts) part.put(translated.get(part.id)!);

  const video = spec.scenes.some((s) => s.narration.trim() || s.dialogue.trim());
  for (const scene of spec.scenes) {
    sayAgain(scene);
    const spoken = `${scene.narration} ${scene.dialogue}`.toLowerCase();
    scene.emphasis = (data.emphasis.find((e) => e.scene === scene.id)?.words ?? []).filter((w) => w.trim() && w.length <= 40 && spoken.includes(w.toLowerCase())).slice(0, 3);
    // A clip keeps its length; other scenes get the time the new words need.
    if (video && !scene.dialogue.trim()) {
      const words = scene.narration.split(/\s+/).filter(Boolean).length;
      scene.durationMs = Math.round(Math.min(30_000, Math.max(scene.durationMs, readingSeconds(scene) * 1000, words ? (words / 2.6 + 0.5) * 1000 : 0)));
    }
  }
  spec.language = input.language;
  const { voice } = spec.audio;
  voice.assetId = null;
  // ElevenLabs voices speak every language we offer; others may not.
  if (voice.model && !voice.model.startsWith("elevenlabs/")) {
    voice.model = null;
    voice.voice = null;
  }
  return { spec: creationSpec.parse(spec), ...meta, costUsd };
}

export async function translateCreation(project: Project, creation: Creation, language: Language): Promise<{ creation: Creation; notes: string[]; costUsd: number }> {
  const brand = readyBrand(project);
  const hybrid = await getHybridApi({ userId: project.userId, projectId: project.id, feature: "translate" });
  const source = creationSpec.parse(creation.spec);
  const { spec, title, caption, costUsd } = await translateSpec(hybrid, { spec: source, title: creation.title, caption: creation.caption, language, brandName: brand.identity.name, tone: brand.voice.tone });
  const checks = checkCreation({ type: creation.type, spec, brand, pages: await pageTexts(project.id), caption });
  const [made] = await dataDb
    .insert(schema.creations)
    .values({ projectId: project.id, ideaId: creation.ideaId, type: creation.type, title: `${title.slice(0, 100)} (${LANGUAGES[language]})`, format: creation.format, spec, checks, caption, status: "ready" })
    .returning();
  const numbered = (fits: (scene: CreationSpec["scenes"][number]) => boolean) => spec.scenes.flatMap((s, i) => (fits(s) ? [i + 1] : [])).join(", ");
  const lettered = numbered((s) => [s.media, s.background].some((ref) => ref?.assetId && ref.made?.allowText));
  const spoken = CREATION_TYPES[creation.type].video ? numbered((s) => Boolean(s.dialogue.trim() && s.media?.assetId && !speakerOf(s))) : "";
  const presenter = numbered((s) => Boolean(speakerOf(s)));
  const notes = [
    presenter && `The presenter in scene ${presenter} says it in ${LANGUAGES[language]} once it is rendered, which pays for a new clip.`,
    lettered && `The picture in scene ${lettered} has words drawn into it, which are still in the first language.`,
    spoken && `The person in scene ${spoken} still speaks the first language, with ${LANGUAGES[language]} captions. Making the clip again changes the speech.`,
  ].filter((n): n is string => Boolean(n));
  return { creation: made!, notes, costUsd };
}

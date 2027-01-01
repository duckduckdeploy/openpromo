import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { CREATION_TYPES, type MediaFormat } from "@openpromo/shared";
import { Zip, ZipPassThrough } from "fflate";
import { and, asc, desc, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import { dataDb, schema } from "../db";
import { badRequest } from "../lib/errors";
import { localFile, type Asset } from "../lib/media-store";
import { publicUrl } from "../lib/object-storage";
import { versionOf } from "./approvals";

/** The zip format without extensions ends at 4 GB. */
const MAX_BYTES = 3.5e9;

/** Why a post has files in the pack, or none. */
export type ExportState = "ready" | "changed after rendering" | "not rendered";

export type ExportPost = {
  id: string;
  date: string | null;
  title: string;
  type: keyof typeof CREATION_TYPES;
  channel: string | null;
  caption: string;
  state: ExportState;
  folder: string;
  /** The scenes and caption as they are now (services/approvals.ts). */
  version: string;
  /** `part`: goes with another file (a thumbnail, captions). */
  files: { name: string; asset: Asset; format: MediaFormat; part: boolean; posterId: string | null }[];
};

/** A name every system can store: no path characters, no trailing dots, not too long. */
export function safeName(text: string): string {
  const name = text
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return [...name].slice(0, 80).join("").replace(/[. ]+$/, "") || "Post";
}

/**
 * The posts of a pack with their newest files, one set per size. A file made before the last change
 * to the scenes is left out: it is not what the editor shows any more.
 */
async function exportPosts(where: SQL | undefined): Promise<ExportPost[]> {
  const { creations, ideas, renders, assets } = schema;
  const rows = await dataDb
    .select({
      id: creations.id,
      date: creations.plannedFor,
      title: creations.title,
      type: creations.type,
      format: creations.format,
      caption: creations.caption,
      status: creations.status,
      channel: ideas.channel,
      specHash: sql<string>`md5(${creations.spec}::text)`,
      version: versionOf,
    })
    .from(creations)
    .leftJoin(ideas, eq(ideas.id, creations.ideaId))
    .where(where)
    .orderBy(asc(creations.plannedFor), asc(creations.createdAt));
  if (!rows.length) return [];
  const done = await dataDb
    .selectDistinctOn([renders.creationId, renders.format])
    .from(renders)
    .where(and(inArray(renders.creationId, rows.map((r) => r.id)), eq(renders.status, "done")))
    .orderBy(renders.creationId, renders.format, desc(renders.createdAt));
  const fileIds = done.flatMap((r) => [...r.outputAssetIds, r.posterAssetId, r.captionsAssetId]).filter((id): id is string => Boolean(id));
  const files = new Map((fileIds.length ? await dataDb.select().from(assets).where(inArray(assets.id, fileIds)) : []).map((a) => [a.id, a]));

  const folders = new Set<string>();
  return rows.map(({ status, specHash, format: own, ...row }) => {
    // The size it was written for comes first.
    const all = done.filter((r) => r.creationId === row.id).sort((a, b) => Number(b.format === own) - Number(a.format === own));
    // Renders from before the hash was kept count while nothing was edited since.
    const current = all.filter((r) => (r.specHash ? r.specHash === specHash : status === "done"));
    const base = safeName(row.date ? `${row.date} ${row.title}` : row.title);
    let folder = base;
    for (let n = 2; folders.has(folder.toLowerCase()); n++) folder = `${base} (${n})`;
    folders.add(folder.toLowerCase());

    const named: ExportPost["files"] = [];
    for (const render of current) {
      const { format, posterAssetId } = render;
      const add = (id: string | null, name: string, part = false) => {
        const asset = id ? files.get(id) : undefined;
        if (asset) named.push({ name: `${name}.${asset.path.split(".").pop()}`, asset, format, part, posterId: posterAssetId !== id ? posterAssetId : null });
      };
      const slides = render.outputAssetIds.filter((id) => files.get(id)?.kind !== "document");
      for (const id of render.outputAssetIds) add(id, slides.length > 1 && slides.includes(id) ? `${render.format}-${slides.indexOf(id) + 1}` : render.format);
      if (render.posterAssetId && !render.outputAssetIds.includes(render.posterAssetId)) add(render.posterAssetId, `${render.format}-thumbnail`, true);
      add(render.captionsAssetId, `${render.format}-captions`, true);
    }
    return { ...row, state: named.length ? "ready" : all.length ? "changed after rendering" : "not rendered", folder, files: named };
  });
}

export const plannedPosts = (projectId: string, from: string, to: string) =>
  exportPosts(and(eq(schema.creations.projectId, projectId), gte(schema.creations.plannedFor, from), lte(schema.creations.plannedFor, to)));

export const postsById = (creationIds: string[]) => exportPosts(inArray(schema.creations.id, creationIds));

/** A cell for a spreadsheet. One that would be read as a formula starts with a space instead. */
export function csvCell(value: string): string {
  const text = /^[=+\-@\t\r]/.test(value) ? ` ${value}` : value;
  return /[",\r\n]/.test(text) || text !== text.trim() ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The zip, made while it is sent, so a month of videos is never held in memory. */
export function exportZip(posts: ExportPost[]): Readable {
  const bytes = posts.flatMap((p) => p.files).reduce((sum, f) => sum + f.asset.bytes, 0);
  if (!bytes) throw badRequest("There is nothing to export here yet: no post has a finished render of its current version.");
  if (bytes > MAX_BYTES) throw badRequest("These files are too large for one zip. Choose fewer days.");
  return Readable.from(zipChunks(posts), { objectMode: false });
}

async function* zipChunks(posts: ExportPost[]): AsyncGenerator<Uint8Array> {
  let ready: Uint8Array[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    ready.push(chunk);
  });
  const take = () => {
    const chunks = ready;
    ready = [];
    return chunks;
  };
  const text = (name: string, content: string) => {
    // Pictures and videos are compressed already, so nothing is compressed again.
    const entry = new ZipPassThrough(name);
    zip.add(entry);
    entry.push(Buffer.from(content), true);
  };

  const rows = [["date", "status", "title", "type", "channel", "caption", "files", "links"]];
  for (const post of posts) {
    const sent: ExportPost["files"] = [];
    for (const file of post.files) {
      const source = await localFile(file.asset);
      if (!source) continue;
      const entry = new ZipPassThrough(`${post.folder}/${file.name}`);
      zip.add(entry);
      for await (const chunk of createReadStream(source)) {
        entry.push(chunk as Buffer);
        yield* take();
      }
      entry.push(new Uint8Array(0), true);
      yield* take();
      sent.push(file);
    }
    if (sent.length && post.caption) text(`${post.folder}/caption.txt`, post.caption);
    rows.push([
      post.date ?? "",
      post.files.length && !sent.length ? "file missing" : post.state,
      post.title,
      CREATION_TYPES[post.type].label,
      post.channel ?? "",
      post.caption,
      sent.map((f) => `${post.folder}/${f.name}`).join("\n"),
      // Public addresses, for schedulers that fetch the media; only installs with a CDN have them.
      sent.flatMap((f) => publicUrl(f.asset.path) ?? []).join("\n"),
    ]);
  }
  // The mark at the start tells Excel the file is UTF-8.
  text("posts.csv", `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`);
  zip.end();
  yield* take();
}

import { createHmac, timingSafeEqual } from "node:crypto";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { dataDb, schema } from "../db";
import { env } from "../env";

/**
 * A client opens a link like /review/<id>.<signature> without an account. The signature is made from
 * the id, so the link can be shown again later and nothing secret is stored; deleting the row ends it.
 */
const sign = (id: string) => createHmac("sha256", env.AUTH_SECRET).update(`approval-link:${id}`).digest("base64url");

export const approvalUrl = (id: string) => `${env.APP_URL.replace(/\/+$/, "")}/review/${id}.${sign(id)}`;

/** The link's id if the token is genuine. */
export function approvalId(token: string): string | null {
  const [id = "", given = ""] = token.split(".");
  const expected = Buffer.from(sign(id));
  const actual = Buffer.from(given);
  return /^[0-9a-f-]{36}$/.test(id) && expected.length === actual.length && timingSafeEqual(expected, actual) ? id : null;
}

/** What the client sees of a creation: its scenes and its caption. Any change to them is another version. */
export const versionOf = sql<string>`md5(md5(${schema.creations.spec}::text) || ${schema.creations.caption})`;

export type Approval = { status: "waiting" | "approved" | "changes"; comment: string; reviewer: string; decidedAt: Date | null };

/** A decision counts for the version it was made on; after an edit the client is asked again. */
export const standing = (item: { status: Approval["status"]; version: string | null }, version: string): Approval["status"] => (item.version === version ? item.status : "waiting");

/** Where each creation stands with the client, from the newest link it is in. */
export async function approvalsOf(creationIds: string[]): Promise<Map<string, Approval>> {
  if (!creationIds.length) return new Map();
  const { approvalItems: items, approvalLinks: links, creations } = schema;
  const rows = await dataDb
    .selectDistinctOn([items.creationId], { creationId: items.creationId, status: items.status, version: items.version, comment: items.comment, reviewer: items.reviewer, decidedAt: items.decidedAt, now: versionOf })
    .from(items)
    .innerJoin(links, eq(links.id, items.linkId))
    .innerJoin(creations, eq(creations.id, items.creationId))
    .where(inArray(items.creationId, creationIds))
    .orderBy(items.creationId, desc(links.createdAt));
  return new Map(rows.map(({ creationId, version, now, ...row }) => [creationId, { ...row, status: standing({ status: row.status, version }, now) }]));
}

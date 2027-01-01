import { desc, eq, inArray, sql } from "drizzle-orm";
import { dataDb, schema } from "../db";
import { env } from "../env";
import { readSignedId, signedId } from "../lib/signed-id";

/** A client opens a link like /review/<signed id> without an account. */
export const approvalUrl = (id: string) => `${env.APP_URL.replace(/\/+$/, "")}/review/${signedId("approval-link", id)}`;

/** The link's id if the token is genuine. */
export const approvalId = (token: string) => readSignedId("approval-link", token);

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

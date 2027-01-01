import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { addDays, MEDIA_FORMATS } from "@openpromo/shared";
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { dataDb, db, schema } from "../db";
import { env } from "../env";
import { signedAssetUrl } from "../lib/asset-links";
import { decrypt, encrypt } from "../lib/crypto";
import { badRequest } from "../lib/errors";
import { canSendMail, sendMail } from "../lib/mail";
import { postJson } from "../lib/post-json";
import { approvalsOf } from "./approvals";
import type { Project } from "./creations";
import { plannedPosts, postsById } from "./export";

/**
 * Hands finished posts to a tool that publishes them (n8n, Zapier, Make, your own code). On a post's
 * day, from the chosen time, it is sent to the project's address once. Signed as in
 * standardwebhooks.com, so the receiver can check it with a ready-made library.
 */

export type Webhook = typeof schema.webhooks.$inferSelect;
export type Delivery = typeof schema.deliveries.$inferSelect;

/** Minutes until the next try after each failed one. Links to the files work for 24 hours. */
const RETRY_MINUTES = [5, 15, 60, 180];
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;

export const newSecret = () => encrypt(`whsec_${randomBytes(32).toString("base64")}`);
export const secretOf = (hook: Webhook) => decrypt(hook.secret);

/** The day and time in a time zone: "2027-02-09" and "09:05". */
export function localNow(timezone: string, now = new Date()): { day: string; time: string } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export function signatureOf(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

async function send(hook: Webhook, id: string, type: "post.due" | "test", data: unknown): Promise<number> {
  const timestamp = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ type, timestamp: new Date(timestamp * 1000).toISOString(), data });
  return postJson(hook.url, { "webhook-id": id, "webhook-timestamp": String(timestamp), "webhook-signature": signatureOf(secretOf(hook), id, timestamp, body) }, body);
}

const refused = (status: number) => (status >= 300 && status < 400 ? `The address answered with a redirect (${status}). Use the address it leads to.` : `The address answered ${status}.`);

/** Sends a sample, so the other tool can be set up before a real post is due. */
export async function sendTest(project: Project, hook: Webhook): Promise<{ status: number }> {
  const sample = { id: randomUUID(), project: { id: project.id, name: project.name }, date: localNow(hook.timezone).day, title: "A test from OpenPromo", type: "image", channel: "instagram", caption: "This is a test. Nothing has to be posted.", files: [] };
  const status = await send(hook, `test_${randomUUID()}`, "test", sample).catch((error: Error) => {
    throw badRequest(`It could not be sent: ${error.message}`);
  });
  if (status < 200 || status >= 300) throw badRequest(refused(status));
  return { status };
}

/** What a receiver gets for one post; null when it has no finished, current files. */
async function payloadOf(project: Pick<Project, "id" | "name">, creationId: string) {
  const [post] = await postsById([creationId]);
  if (!post || post.state !== "ready") return null;
  return {
    id: post.id,
    project: { id: project.id, name: project.name },
    date: post.date,
    title: post.title,
    type: post.type,
    channel: post.channel,
    caption: post.caption,
    files: post.files.map(({ asset, format, part, name }) => ({ url: signedAssetUrl(asset.id), name, mime: asset.mime, size: MEDIA_FORMATS[format].ratio, format, use: !part ? "media" : asset.role === "captions" ? "captions" : "thumbnail" })),
  };
}

/** Takes a delivery and sends it. Taking it first means two runs at once cannot both send it. */
async function deliver(deliveryId: string): Promise<Delivery | null> {
  const { deliveries, webhooks, projects } = schema;
  const [row] = await dataDb
    .update(deliveries)
    .set({ attempts: sql`${deliveries.attempts} + 1`, nextAttemptAt: new Date(Date.now() + 10 * 60_000) })
    .where(and(eq(deliveries.id, deliveryId), eq(deliveries.status, "pending"), lte(deliveries.nextAttemptAt, new Date())))
    .returning();
  if (!row) return null;
  const [target] = await dataDb.select({ hook: webhooks, project: projects }).from(webhooks).innerJoin(projects, eq(projects.id, webhooks.projectId)).where(eq(webhooks.projectId, row.projectId));
  const finish = async (set: Partial<Delivery>) => (await dataDb.update(deliveries).set(set).where(eq(deliveries.id, row.id)).returning())[0] ?? null;
  if (!target) return finish({ status: "failed", error: "The posting address was removed." });

  let error: string;
  try {
    const payload = await payloadOf(target.project, row.creationId);
    if (!payload) return finish({ status: "failed", error: "The post was changed after it was rendered. Render it again, then send it." });
    const status = await send(target.hook, row.id, "post.due", payload);
    if (status >= 200 && status < 300) return finish({ status: "sent", error: null, sentAt: new Date() });
    error = refused(status);
  } catch (cause) {
    error = `It could not be sent: ${cause instanceof Error ? cause.message : String(cause)}`;
  }
  if (row.attempts < MAX_ATTEMPTS) return finish({ error, nextAttemptAt: new Date(Date.now() + RETRY_MINUTES[row.attempts - 1]! * 60_000) });
  await tellOwner(target.project, error).catch(() => {});
  return finish({ status: "failed", error });
}

async function tellOwner(project: Project, error: string) {
  if (!canSendMail) return;
  const [owner] = await db.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, project.userId));
  if (!owner) return;
  const name = project.name.replace(/[\s\x00-\x1f]+/g, " ").slice(0, 80);
  await sendMail({ to: owner.email, subject: "A post could not be handed over for posting", text: `A post of "${name}" that was planned for today could not be sent to your posting address after ${MAX_ATTEMPTS} tries.\n\n${error}\n\nSee it on the calendar, under Posting:\n\n${env.APP_URL.replace(/\/+$/, "")}/p/${project.id}/calendar\n` });
}

/** Sends one post now, also when it was sent before. */
export async function sendNow(project: Project, creationId: string): Promise<Delivery> {
  const { deliveries, webhooks } = schema;
  const [hook] = await dataDb.select().from(webhooks).where(eq(webhooks.projectId, project.id));
  if (!hook) throw badRequest("Set up a posting address on the calendar first.");
  if (!(await payloadOf(project, creationId))) throw badRequest("Render the post first: it has no finished files of its current version.");
  // A new id, so that a receiver that drops repeats takes this one.
  const [row] = await dataDb
    .insert(deliveries)
    .values({ projectId: project.id, creationId })
    .onConflictDoUpdate({ target: deliveries.creationId, set: { id: randomUUID(), status: "pending", attempts: 0, error: null, nextAttemptAt: new Date(), sentAt: null } })
    .returning();
  const sent = await deliver(row!.id);
  return sent ?? row!;
}

/** Queues what is due today and sends whatever is waiting. Runs every few minutes. */
export async function sendDuePosts(now = new Date()): Promise<number> {
  const { deliveries, webhooks } = schema;
  for (const hook of await dataDb.select().from(webhooks)) {
    const { day, time } = localNow(hook.timezone, now);
    // Yesterday stays open for a few minutes: a time just before midnight would otherwise fall between two runs.
    const days = [...(time < "00:10" ? [addDays(day, -1)] : []), ...(time >= hook.time ? [day] : [])].filter((d) => d >= hook.startsOn);
    if (!days.length) continue;
    const ready = (await plannedPosts(hook.projectId, days[0]!, days.at(-1)!)).filter((p) => p.state === "ready");
    if (!ready.length) continue;
    const approvals = await approvalsOf(ready.map((p) => p.id));
    // A client who was asked has to approve first.
    const due = ready.filter(({ id }) => (approvals.has(id) ? approvals.get(id)!.status === "approved" : !hook.onlyApproved));
    // One row for each post: what was sent is not sent again by itself, also when it is moved to another day.
    if (due.length) await dataDb.insert(deliveries).values(due.map((p) => ({ projectId: hook.projectId, creationId: p.id }))).onConflictDoNothing();
  }
  const waiting = await dataDb.select({ id: deliveries.id }).from(deliveries).where(and(eq(deliveries.status, "pending"), lte(deliveries.nextAttemptAt, new Date()))).orderBy(deliveries.createdAt).limit(200);
  let sent = 0;
  const workers = Array.from({ length: 4 }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) if ((await deliver(next.id))?.status === "sent") sent++;
  });
  await Promise.all(workers);
  return sent;
}

export async function recentDeliveries(projectId: string) {
  const { deliveries, creations } = schema;
  return dataDb
    .select({ id: deliveries.id, creationId: deliveries.creationId, title: creations.title, plannedFor: creations.plannedFor, status: deliveries.status, attempts: deliveries.attempts, error: deliveries.error, sentAt: deliveries.sentAt, nextAttemptAt: deliveries.nextAttemptAt })
    .from(deliveries)
    .innerJoin(creations, eq(creations.id, deliveries.creationId))
    .where(eq(deliveries.projectId, projectId))
    .orderBy(desc(deliveries.createdAt))
    .limit(30);
}

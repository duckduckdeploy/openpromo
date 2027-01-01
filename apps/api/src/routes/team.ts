import { and, asc, eq, gt, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dataDb, db, schema } from "../db";
import { env } from "../env";
import { requireProject, requireSessionUser, requireUser } from "../lib/context";
import { AppError, conflict, notFound, parse, uuidParam } from "../lib/errors";
import { canSendMail, sendMail } from "../lib/mail";
import { readSignedId, signedId } from "../lib/signed-id";
import { fixedWindow } from "../lib/visitor";

const role = z.enum(["editor", "viewer"]);
const DAYS = 14;
const MAX_PEOPLE = 50;
const inviteUrl = (id: string) => `${env.APP_URL.replace(/\/+$/, "")}/join/${signedId("project-invite", id)}`;
/** Names end up in an email: one line, and nothing a mail program turns into a link. */
const plain = (text: string) => text.replace(/[\s\x00-\x1f]+/g, " ").replace(/[:/.@]+/g, " ").trim().slice(0, 80);

const peopleOf = async (ids: string[]) => new Map((await db.select({ id: schema.user.id, name: schema.user.name, email: schema.user.email }).from(schema.user).where(inArray(schema.user.id, ids))).map((u) => [u.id, u]));

async function team(projectId: string, ownerId: string, asOwner: boolean) {
  const { projectMembers: members, projectInvites: invites } = schema;
  const [rows, open] = await Promise.all([
    dataDb.select().from(members).where(eq(members.projectId, projectId)).orderBy(asc(members.createdAt)),
    asOwner ? dataDb.select().from(invites).where(and(eq(invites.projectId, projectId), gt(invites.expiresAt, new Date()))).orderBy(asc(invites.createdAt)) : [],
  ]);
  const people = await peopleOf([ownerId, ...rows.map((r) => r.userId)]);
  const person = (id: string) => ({ userId: id, name: people.get(id)?.name ?? "Deleted account", email: people.get(id)?.email ?? "" });
  return {
    people: [{ ...person(ownerId), role: "owner" as const }, ...rows.map((r) => ({ ...person(r.userId), role: r.role }))],
    // Only the owner sees open invitations: whoever has the link can use it.
    invites: open.map((i) => ({ id: i.id, role: i.role, email: i.email, expiresAt: i.expiresAt, url: inviteUrl(i.id) })),
  };
}

async function openInvite(token: string) {
  const id = readSignedId("project-invite", token);
  const [row] = id
    ? await dataDb.select({ invite: schema.projectInvites, project: schema.projects }).from(schema.projectInvites).innerJoin(schema.projects, eq(schema.projects.id, schema.projectInvites.projectId)).where(eq(schema.projectInvites.id, id))
    : [];
  if (!row || row.invite.expiresAt < new Date()) throw new AppError(404, "link_closed", "This invitation was used, has expired or was withdrawn. Ask for a new one.");
  return row;
}

export async function teamRoutes(app: FastifyInstance) {
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/members", async (request) => {
    const user = await requireUser(request);
    const project = await requireProject(user, request.params.projectId);
    return { ok: true, data: await team(project.id, project.userId, project.role === "owner") };
  });

  // Who may work on a project, and so spend its owner's credit, is decided in the dashboard: an
  // agent with an API key cannot let anyone in.
  const inviteAllowed = fixedWindow(20, 60 * 60_000);
  app.post<{ Params: { projectId: string } }>("/projects/:projectId/invites", async (request, reply) => {
    const user = await requireSessionUser(request);
    const project = await requireProject(user, request.params.projectId, "owner");
    const input = parse(z.object({ role, email: z.email().max(200).optional() }), request.body);
    if (!inviteAllowed(user.id)) throw new AppError(429, "rate_limited", "That is a lot of invitations. Try again in an hour.");
    const now = await team(project.id, project.userId, true);
    if (now.people.length + now.invites.length > MAX_PEOPLE) throw conflict(`A project can have up to ${MAX_PEOPLE} people.`);
    const [invite] = await dataDb.insert(schema.projectInvites).values({ projectId: project.id, role: input.role, email: input.email, expiresAt: new Date(Date.now() + DAYS * 86_400_000) }).returning();
    const url = inviteUrl(invite!.id);
    let emailed = false;
    if (input.email && canSendMail) {
      emailed = await sendMail({
        to: input.email,
        subject: "An invitation to a project on OpenPromo",
        text: `${plain(user.name) || "Someone"} invites you to work on "${plain(project.name)}" in OpenPromo.\n\nOpen this link to join:\n\n${url}\n\nIt works once, for ${DAYS} days. If you were not expecting this, ignore it: nothing happens.\n`,
      }).then(
        () => true,
        (error: unknown) => (request.log.error({ error }, "could not send an invitation"), false),
      );
    }
    return reply.status(201).send({ ok: true, data: { id: invite!.id, role: invite!.role, email: invite!.email, expiresAt: invite!.expiresAt, url, emailed } });
  });

  app.delete<{ Params: { projectId: string; inviteId: string } }>("/projects/:projectId/invites/:inviteId", async (request) => {
    const user = await requireSessionUser(request);
    const project = await requireProject(user, request.params.projectId, "owner");
    const [gone] = await dataDb.delete(schema.projectInvites).where(and(eq(schema.projectInvites.id, uuidParam(request.params.inviteId, "Invitation")), eq(schema.projectInvites.projectId, project.id))).returning();
    if (!gone) throw notFound("Invitation");
    return { ok: true, data: { deleted: true } };
  });

  app.patch<{ Params: { projectId: string; userId: string } }>("/projects/:projectId/members/:userId", async (request) => {
    const user = await requireSessionUser(request);
    const project = await requireProject(user, request.params.projectId, "owner");
    const input = parse(z.object({ role }), request.body);
    const [updated] = await dataDb.update(schema.projectMembers).set(input).where(and(eq(schema.projectMembers.projectId, project.id), eq(schema.projectMembers.userId, request.params.userId))).returning();
    if (!updated) throw notFound("Person");
    return { ok: true, data: await team(project.id, project.userId, true) };
  });

  // The owner removes someone, or a member leaves.
  app.delete<{ Params: { projectId: string; userId: string } }>("/projects/:projectId/members/:userId", async (request) => {
    const user = await requireSessionUser(request);
    const project = await requireProject(user, request.params.projectId, request.params.userId === user.id ? "viewer" : "owner");
    const [gone] = await dataDb.delete(schema.projectMembers).where(and(eq(schema.projectMembers.projectId, project.id), eq(schema.projectMembers.userId, request.params.userId))).returning();
    if (!gone) throw notFound("Person");
    return { ok: true, data: { deleted: true } };
  });

  // ── Joining ──────────────────────────────────────────────────────────────
  app.get<{ Params: { token: string } }>("/join/:token", async (request, reply) => {
    const { invite, project } = await openInvite(request.params.token);
    reply.header("cache-control", "private, no-store");
    return { ok: true, data: { project: project.name, role: invite.role, from: (await peopleOf([project.userId])).get(project.userId)?.name ?? "" } };
  });

  app.post<{ Params: { token: string } }>("/join/:token", async (request) => {
    const user = await requireSessionUser(request);
    const { invite, project } = await openInvite(request.params.token);
    if (project.userId === user.id) throw conflict("This is your own project. Send the link to the person you want to invite.");
    await dataDb.transaction(async (tx) => {
      // Two people opening the link together: the one who deletes the invitation gets in.
      const [used] = await tx.delete(schema.projectInvites).where(eq(schema.projectInvites.id, invite.id)).returning();
      if (!used) throw new AppError(404, "link_closed", "This invitation was just used. Ask for a new one.");
      await tx.insert(schema.projectMembers).values({ projectId: project.id, userId: user.id, role: used.role }).onConflictDoUpdate({ target: [schema.projectMembers.projectId, schema.projectMembers.userId], set: { role: used.role } });
    });
    return { ok: true, data: { projectId: project.id } };
  });
}

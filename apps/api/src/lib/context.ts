import { and, eq } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { dataDb, db, schema } from "../db";
import type { MemberRole } from "../db/data-schema";
import { auth } from "./auth";
import { sha256 } from "./crypto";
import { AppError, notFound, unauthorized } from "./errors";
import { userForAccessToken } from "../services/oauth";

/** How the request authenticated. Only "session" may manage keys, the spending limit and connected apps. */
export type AuthedUser = { id: string; email: string; name: string; via: "session" | "api_key" | "oauth" };

export type Role = "owner" | MemberRole;
const RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };
/** A signed-in user, with the role this request takes in a project. */
export type Accessor = AuthedUser & { needs: Role };

function toHeaders(request: FastifyRequest): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

export async function resolveUser(request: FastifyRequest): Promise<AuthedUser | null> {
  const authorization = request.headers.authorization;
  // An OAuth access token, issued to an MCP client such as ChatGPT. Checked before API keys,
  // which share the opro_ prefix; an API key whose random part happens to start with at_ falls
  // through to the key lookup below.
  if (authorization?.startsWith("Bearer opro_at_")) {
    const user = await userForAccessToken(authorization.slice("Bearer ".length).trim());
    if (user) return { ...user, via: "oauth" };
  }
  if (authorization?.startsWith("Bearer opro_")) {
    const hash = sha256(authorization.slice("Bearer ".length).trim());
    const [row] = await db
      .select({ keyId: schema.apiKeys.id, id: schema.user.id, email: schema.user.email, name: schema.user.name })
      .from(schema.apiKeys)
      .innerJoin(schema.user, eq(schema.user.id, schema.apiKeys.userId))
      .where(eq(schema.apiKeys.hash, hash))
      .limit(1);
    if (!row) return null;
    void db.update(schema.apiKeys).set({ lastUsedAt: new Date() }).where(eq(schema.apiKeys.id, row.keyId)).catch(() => {});
    return { id: row.id, email: row.email, name: row.name, via: "api_key" };
  }
  // Any other Authorization header is refused rather than falling back to the session cookie.
  if (authorization) return null;
  const session = await auth.api.getSession({ headers: toHeaders(request) });
  if (!session) return null;
  return { id: session.user.id, email: session.user.email, name: session.user.name, via: "session" };
}

export async function requireUser(request: FastifyRequest): Promise<Accessor> {
  const user = await resolveUser(request);
  if (!user) throw unauthorized();
  return { ...user, needs: request.method === "GET" || request.method === "HEAD" ? "viewer" : "editor" };
}

/**
 * For routes that change spending, keys or connections. API keys and OAuth tokens
 * (agents, connected apps) may read and run, but not raise their own limits.
 */
export async function requireSessionUser(request: FastifyRequest): Promise<Accessor> {
  const user = await requireUser(request);
  if (user.via !== "session") throw new AppError(403, "forbidden", "Change this from the dashboard, signed in");
  return user;
}

/** The role someone has in a project, or null when it is none of their business. */
export async function roleIn(userId: string, project: { id: string; userId: string }): Promise<Role | null> {
  if (project.userId === userId) return "owner";
  const { projectMembers: members } = schema;
  const [member] = await dataDb.select({ role: members.role }).from(members).where(and(eq(members.projectId, project.id), eq(members.userId, userId))).limit(1);
  return member?.role ?? null;
}

/**
 * Lets the user through to something in a project. What they need follows from the request (see
 * `needs`): reading takes a viewer, anything else an editor. Pass `needs` only to ask for more or
 * less than that.
 */
export async function requireAccess(user: Accessor, project: { id: string; userId: string } | undefined, what: string, needs: Role = user.needs): Promise<Role> {
  const role = project ? await roleIn(user.id, project) : null;
  if (!role) throw notFound(what);
  if (RANK[role] < RANK[needs]) throw new AppError(403, "forbidden", needs === "owner" ? "Only the project's owner can do this." : "You can look at this project but not change it. Ask its owner to make you an editor.");
  return role;
}

export async function requireProject(user: Accessor, projectId: string, needs?: Role) {
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) throw notFound("Project");
  const [project] = await dataDb.select().from(schema.projects).where(eq(schema.projects.id, projectId)).limit(1);
  const role = await requireAccess(user, project, "Project", needs);
  return { ...project!, role };
}

export { toHeaders };

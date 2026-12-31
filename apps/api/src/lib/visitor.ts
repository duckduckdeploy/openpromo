import type { FastifyRequest } from "fastify";
import { env } from "../env";

/** The visitor's address for rate limits: the edge proxy's header when one is set (CLIENT_IP_HEADER). */
export function visitorOf(request: FastifyRequest) {
  const header = env.CLIENT_IP_HEADER ? request.headers[env.CLIENT_IP_HEADER.toLowerCase()] : undefined;
  return (Array.isArray(header) ? header[0] : header) || request.ip;
}

/** Counts per key (an address, a user) in a fixed window, in memory. Returns false once over the limit. */
export function fixedWindow(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (key: string) => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [old, hit] of hits) if (hit.resetAt <= now) hits.delete(old);
    const hit = hits.get(key);
    if (!hit || hit.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    hit.count += 1;
    return hit.count <= limit;
  };
}

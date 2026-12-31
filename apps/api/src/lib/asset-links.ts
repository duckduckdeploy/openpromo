import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../env";

/**
 * Links to a file that work without signing in, for agents: an app connected with OAuth (ChatGPT,
 * Claude on the web) has no key to send, and people open the link in a browser. Each link opens one
 * file and stops working after a day.
 */
const TTL_MS = 24 * 60 * 60_000;

const sign = (assetId: string, expires: string) => createHmac("sha256", env.AUTH_SECRET).update(`asset-link:${assetId}:${expires}`).digest("base64url");

export function signedAssetUrl(assetId: string, download = false): string {
  const expires = String(Date.now() + TTL_MS);
  const query = new URLSearchParams({ expires, sig: sign(assetId, expires), ...(download ? { download: "1" } : {}) });
  return `${env.API_URL.replace(/\/+$/, "")}/api/assets/${assetId}/file?${query}`;
}

export function isSignedAssetRequest(assetId: string, query: { expires?: unknown; sig?: unknown }): boolean {
  if (typeof query.expires !== "string" || typeof query.sig !== "string" || !(Number(query.expires) > Date.now())) return false;
  const expected = Buffer.from(sign(assetId, query.expires));
  const given = Buffer.from(query.sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

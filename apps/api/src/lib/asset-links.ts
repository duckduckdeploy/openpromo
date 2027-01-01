import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../env";

/**
 * Links to a file (or the zip of a project's posts) that work without signing in, for agents: an app connected with OAuth (ChatGPT,
 * Claude on the web) has no key to send, and people open the link in a browser. Each link opens one
 * file and stops working after a day.
 */
const TTL_MS = 24 * 60 * 60_000;

const sign = (what: string, expires: string) => createHmac("sha256", env.AUTH_SECRET).update(`${what}:${expires}`).digest("base64url");
const assetKey = (assetId: string) => `asset-link:${assetId}`;
const exportKey = (projectId: string, from: string, to: string) => `export-link:${projectId}:${from}:${to}`;

export function signedAssetUrl(assetId: string, download = false): string {
  const expires = String(Date.now() + TTL_MS);
  const query = new URLSearchParams({ expires, sig: sign(assetKey(assetId), expires), ...(download ? { download: "1" } : {}) });
  return `${env.API_URL.replace(/\/+$/, "")}/api/assets/${assetId}/file?${query}`;
}

export function signedExportUrl(projectId: string, from: string, to: string): string {
  const expires = String(Date.now() + TTL_MS);
  const query = new URLSearchParams({ from, to, expires, sig: sign(exportKey(projectId, from, to), expires) });
  return `${env.API_URL.replace(/\/+$/, "")}/api/projects/${projectId}/export.zip?${query}`;
}

type Signed = { expires?: unknown; sig?: unknown };
export const isSignedAssetRequest = (assetId: string, query: Signed) => isSigned(assetKey(assetId), query);
export const isSignedExportRequest = (projectId: string, from: string, to: string, query: Signed) => isSigned(exportKey(projectId, from, to), query);

function isSigned(what: string, query: Signed): boolean {
  if (typeof query.expires !== "string" || typeof query.sig !== "string" || !(Number(query.expires) > Date.now())) return false;
  const expected = Buffer.from(sign(what, query.expires));
  const given = Buffer.from(query.sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

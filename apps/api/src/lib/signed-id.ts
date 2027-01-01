import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../env";

/**
 * "<id>.<signature>" for links that work by themselves. The signature is made from the id, so a
 * link can be shown again later and nothing secret is stored; deleting the row ends it.
 */
const sign = (kind: string, id: string) => createHmac("sha256", env.AUTH_SECRET).update(`${kind}:${id}`).digest("base64url");

export const signedId = (kind: string, id: string) => `${id}.${sign(kind, id)}`;

/** The id if the token is genuine. */
export function readSignedId(kind: string, token: string): string | null {
  const [id = "", given = ""] = token.split(".");
  const expected = Buffer.from(sign(kind, id));
  const actual = Buffer.from(given);
  return /^[0-9a-f-]{36}$/.test(id) && expected.length === actual.length && timingSafeEqual(expected, actual) ? id : null;
}

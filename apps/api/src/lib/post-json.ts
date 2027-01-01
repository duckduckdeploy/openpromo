import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { env } from "../env";
import { guardedLookup } from "./guard-proxy";
import { checkUrlSync, type GuardOptions } from "./ssrf";

/** Public addresses only, unless this install may reach its own network (n8n on the same server). */
const guard = (): GuardOptions => (env.WEBHOOK_ALLOW_PRIVATE_NETWORK === "true" ? { allowPrivateNetwork: true, allowedPorts: Array.from({ length: 65535 }, (_, i) => i + 1) } : {});

/** Why an address cannot be used, or null. */
export function addressProblem(url: string): string | null {
  try {
    const parsed = checkUrlSync(url, guard());
    return parsed.protocol === "https:" || env.WEBHOOK_ALLOW_PRIVATE_NETWORK === "true" ? null : "Use an https address.";
  } catch {
    return "Use a public https address. To reach your own network, set WEBHOOK_ALLOW_PRIVATE_NETWORK=true on the server.";
  }
}

/**
 * Posts JSON to an address a user gave. The address that was checked is the one connected to, and
 * redirects are not followed. Answers with the status; the reply itself is not read.
 */
export function postJson(url: string, headers: Record<string, string>, body: string, timeoutMs = 15_000): Promise<number> {
  return new Promise((resolve, reject) => {
    const problem = addressProblem(url);
    if (problem) return reject(new Error(problem));
    const target = new URL(url);
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const request = send(
      target,
      { method: "POST", lookup: guardedLookup(guard()), agent: false, signal: AbortSignal.timeout(timeoutMs), headers: { ...headers, "content-type": "application/json", "content-length": Buffer.byteLength(body), "user-agent": "OpenPromo" } },
      (response) => {
        resolve(response.statusCode ?? 0);
        response.destroy();
      },
    );
    request.on("error", (error) => reject(error.name === "AbortError" || error.name === "TimeoutError" ? new Error("No answer within 15 seconds") : error));
    request.end(body);
  });
}

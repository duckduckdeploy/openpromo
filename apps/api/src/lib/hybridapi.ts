import { createHash } from "node:crypto";
import { createHybridApi, estimateCost, isHybridApiError, pricing, type HybridApi, type HybridEndpoint, type HybridResult } from "@openpromo/hybridapi";
import { and, eq, gt, gte, isNotNull, sql } from "drizzle-orm";
import { dataDb, db, schema } from "../db";
import { env } from "../env";
import { decrypt } from "./crypto";
import { AppError } from "./errors";

/** `freeOnly`: the caller only makes free calls (balance, model list), so a reached budget is no reason to refuse. */
export type CallContext = { userId: string; projectId?: string | null; feature: string; freeOnly?: boolean };

export function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Spend is counted for the whole account, and for each project, which can have a limit of its own. */
type Scope = { userId: string; projectId?: string };
const scopeKey = (scope: Scope) => scope.projectId ?? scope.userId;

export async function monthSpend(userId: string, projectId?: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${schema.usageLog.costUsd}), 0)::float8` })
    .from(schema.usageLog)
    .where(and(projectId ? eq(schema.usageLog.projectId, projectId) : eq(schema.usageLog.userId, userId), gte(schema.usageLog.createdAt, monthStart())));
  return row?.total ?? 0;
}

/**
 * This process's view of a month's spend, of a user or of one project, so a paid call does not run a SUM over usage_log
 * each time. The API runs as one process, so its own calls are all seen here:
 * - logged: the last SUM, re-read every few seconds, plus rows written since
 * - unwritten: calls that returned but whose usage_log row is not written yet
 * - reserved: the documented worst-case price of paid calls in flight, so calls made together
 *   see each other before any of them has a price
 * - submitted: media jobs HybridAPI has accepted. It charges when a job completes, minutes later, so
 *   each keeps its estimated price reserved until then
 * - openJobs: the same, read from media_jobs, for jobs submitted before a restart
 */
type Spend = {
  month: number;
  logged: number;
  readAt: number;
  reading: Promise<void> | null;
  writtenWhileReading: number;
  unwritten: number;
  reserved: number;
  submitted: Map<string, { amount: number; at: number }>;
  openJobs: Map<string, number>;
};

/** A job nobody has heard from for this long is not going to complete and charge. */
const JOB_HOLD_MS = 6 * 60 * 60_000;

/** Media jobs whose charge is logged, or that failed and never will be. A job picked up again reports its charge again. */
const settledJobs = new Set<string>();

/** For a job whose charge an earlier run already logged (media_jobs.cost_usd is set), or that HybridAPI has dropped. */
export const settleJob = (jobId: string) => void settledJobs.add(jobId);

const SPEND_TTL_MS = 5_000;
const spendByScope = new Map<string, Spend>();

function spendOf(scope: Scope): Spend {
  const key = scopeKey(scope);
  const month = monthStart().getTime();
  let spend = spendByScope.get(key);
  if (!spend) {
    spend = { month, logged: 0, readAt: 0, reading: null, writtenWhileReading: 0, unwritten: 0, reserved: 0, submitted: new Map(), openJobs: new Map() };
    spendByScope.set(key, spend);
  } else if (spend.month !== month) {
    // A new month starts from a fresh SUM. The object stays the same, so calls still in flight
    // stay counted and are taken off again when they finish.
    Object.assign(spend, { month, logged: 0, readAt: 0 });
  }
  return spend;
}

async function freshSpend(scope: Scope): Promise<Spend> {
  const spend = spendOf(scope);
  if (Date.now() - spend.readAt > SPEND_TTL_MS) {
    spend.reading ??= (async () => {
      spend.writtenWhileReading = 0;
      try {
        // A row written while the SUM ran may or may not be in it; it is counted either way, so
        // spend is never under-read (at worst over-read until the next refresh).
        const [logged, openJobs] = await Promise.all([monthSpend(scope.userId, scope.projectId), openJobEstimates(scope)]);
        spend.logged = logged + spend.writtenWhileReading;
        spend.openJobs = openJobs;
        spend.readAt = Date.now();
      } finally {
        spend.reading = null;
      }
    })();
    await spend.reading;
  }
  return spend;
}

/** Estimated prices of the media jobs that HybridAPI may still be working on, by its job id. */
async function openJobEstimates({ userId, projectId }: Scope): Promise<Map<string, number>> {
  const rows = await dataDb
    .select({ jobId: schema.mediaJobs.yepJobId, model: schema.mediaJobs.model, prompt: schema.mediaJobs.prompt, params: schema.mediaJobs.params })
    .from(schema.mediaJobs)
    .where(
      and(
        projectId ? eq(schema.mediaJobs.projectId, projectId) : eq(schema.mediaJobs.userId, userId),
        eq(schema.mediaJobs.status, "running"),
        isNotNull(schema.mediaJobs.yepJobId),
        gt(schema.mediaJobs.createdAt, new Date(Date.now() - JOB_HOLD_MS)),
      ),
    );
  return new Map(rows.map((r) => [r.jobId!, reservationFor("media.queue", [{ model: r.model, prompt: r.prompt, options: r.params.options }])]));
}

function jobsHeld(spend: Spend): number {
  let total = 0;
  for (const [jobId, { amount, at }] of spend.submitted) {
    if (settledJobs.has(jobId) || Date.now() - at > JOB_HOLD_MS) spend.submitted.delete(jobId);
    else total += amount;
  }
  for (const [jobId, amount] of spend.openJobs) if (!spend.submitted.has(jobId) && !settledJobs.has(jobId)) total += amount;
  return total;
}

const spendTotal = (spend: Spend) => spend.logged + spend.unwritten + spend.reserved + jobsHeld(spend);

/** Cost of the user's calls in this process that returned but are not in usage_log yet. */
export function unwrittenSpend(userId: string): number {
  return spendByScope.get(userId)?.unwritten ?? 0;
}

// Client method path ("serp.google") to its endpoint, found once by calling each method of a
// client whose fetch only records the URL (the client calls fetch before its first await).
let methodEndpoints: Map<string, HybridEndpoint> | null = null;

function endpointOf(path: string): HybridEndpoint | undefined {
  if (!methodEndpoints) {
    const found = new Map<string, HybridEndpoint>();
    let seen: string | undefined;
    const probe = createHybridApi({
      apiKey: "probe",
      baseUrl: "http://probe.invalid",
      maxRetries: 0,
      fetch: (url) => {
        seen = new URL(url).pathname;
        return Promise.reject(new Error("probe"));
      },
    });
    const walk = (object: object, prefix: string) => {
      for (const [key, value] of Object.entries(object)) {
        if (typeof value === "function" && key !== "call") {
          seen = undefined;
          void (value as (params: unknown) => Promise<unknown>)({}).catch(() => {});
          if (seen) found.set(`${prefix}${key}`, seen as HybridEndpoint);
        } else if (value !== null && typeof value === "object") walk(value, `${prefix}${key}.`);
      }
    };
    walk(probe, "");
    methodEndpoints = found;
  }
  return methodEndpoints.get(path);
}

/** Worst-case price of a call before it is made: the documented maximum, or the minimum when there is none (token-priced). */
function reservationFor(path: string, args: unknown[]): number {
  const endpoint = path === "call" ? (args[0] as HybridEndpoint) : endpointOf(path);
  if (!endpoint || !pricing[endpoint]) return 0;
  try {
    const estimate = estimateCost(endpoint, (path === "call" ? args[1] : args[0]) as never);
    return estimate.max ?? estimate.min;
  } catch {
    return 0;
  }
}

type Limit = { scope: Scope; budget: number; of: string; over: string };

const budgetReached = ({ budget, of, over }: Limit, spent: number, next = 0) =>
  new AppError(
    402,
    "budget_reached",
    spent >= budget
      ? `${of} of $${budget.toFixed(2)} is reached ($${spent.toFixed(2)} spent). Raise it in Settings to continue.`
      : `This would cost about $${next.toFixed(2)}, which goes over ${over} of $${budget.toFixed(2)} ($${spent.toFixed(2)} spent). Raise it in Settings to continue.`,
  );

// Free methods of the client; they stay usable when the budget is reached.
// media.status is free to poll; a completed status reports the job's charge, which is logged then.
const FREE_METHODS = new Set(["account.balance", "ai.models", "media.status"]);

const isFreeCall = (path: string, args: unknown[]) =>
  FREE_METHODS.has(path) || (path === "call" && pricing[args[0] as HybridEndpoint]?.kind === "free");

type Hooks = {
  /** Awaited ahead of each paid call. Returns a release function, called once the call has finished either way. */
  before: (path: string, args: unknown[]) => Promise<() => void>;
  /** A call that succeeded, before its caller sees the result. */
  after: (path: string, args: unknown[], result: unknown) => void;
};

/** Wraps every method of the client (nested groups included) with the hooks. */
function guarded<T extends object>(target: T, hooks: Hooks, prefix = ""): T {
  return new Proxy(target, {
    get(object, property, receiver) {
      const value: unknown = Reflect.get(object, property, receiver);
      const path = `${prefix}${String(property)}`;
      if (typeof value === "function") {
        const call = async (args: unknown[]) => {
          const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(object, args);
          hooks.after(path, args, result);
          return result;
        };
        return (...args: unknown[]) =>
          isFreeCall(path, args) ? call(args) : hooks.before(path, args).then((release) => call(args).finally(release));
      }
      return value !== null && typeof value === "object" ? guarded(value, hooks, `${path}.`) : value;
    },
  });
}

/**
 * A HybridAPI client bound to the user's own key. Every billed or failed call is written to
 * usage_log, which is what the monthly budget is measured against.
 *
 * A project can have a limit too; a call must fit within both.
 *
 * With a budget set, every paid call is first checked against the month's spend (see Spend:
 * usage_log, calls whose rows are still being written, and the worst-case price of calls in
 * flight, which each call reserves before it is made), so overlapping runs and parallel
 * requests see each other's spend and a long background run stops at the budget instead of
 * only being checked when it starts. A call is allowed only when that total plus its own
 * estimated price stays within the limit; token-priced chat reserves its minimum, so the month
 * can end a few cents over. A media job keeps its reservation until it completes or fails.
 */
export async function getHybridApi(context: CallContext): Promise<HybridApi> {
  const [settings] = await db
    .select()
    .from(schema.userSettings)
    .where(eq(schema.userSettings.userId, context.userId))
    .limit(1);
  if (!settings?.yepapiKeyEnc) {
    throw new AppError(400, "yepapi_key_missing", "Add your HybridAPI key in Settings before running this.");
  }
  const scopes: Scope[] = [{ userId: context.userId }];
  const limits: Limit[] = [];
  if (settings.monthlyBudgetUsd != null) limits.push({ scope: scopes[0]!, budget: settings.monthlyBudgetUsd, of: "Your monthly spending limit", over: "your monthly limit" });
  if (context.projectId) {
    const scope = { userId: context.userId, projectId: context.projectId };
    scopes.push(scope);
    const [project] = await dataDb.select({ name: schema.projects.name, budget: schema.projects.monthlyBudgetUsd }).from(schema.projects).where(eq(schema.projects.id, context.projectId)).limit(1);
    if (project?.budget != null) limits.push({ scope, budget: project.budget, of: `The monthly limit for ${project.name}`, over: `the monthly limit for ${project.name}` });
  }
  // This client's calls whose usage_log row could not be written; they stay counted for it.
  let lost = 0;
  if (!context.freeOnly) {
    for (const limit of limits) {
      const spent = spendTotal(await freshSpend(limit.scope)) + lost;
      if (spent >= limit.budget) throw budgetReached(limit, spent);
    }
  }
  const log = (call: { endpoint: string; ok: boolean; status?: number; costUsd: number; ms: number }) => {
    const spends = scopes.map(spendOf);
    for (const spend of spends) spend.unwritten += call.costUsd;
    void db
      .insert(schema.usageLog)
      .values({
        userId: context.userId,
        projectId: context.projectId ?? null,
        endpoint: call.endpoint,
        feature: context.feature,
        ok: call.ok,
        status: call.status ?? null,
        costUsd: call.costUsd,
        ms: Math.round(call.ms),
      })
      .then(
        () => {
          for (const spend of spends) {
            spend.unwritten -= call.costUsd;
            spend.logged += call.costUsd;
            if (spend.reading) spend.writtenWhileReading += call.costUsd;
          }
        },
        // A row that could not be written stays counted here, so this client still respects the budget.
        () => {
          for (const spend of spends) spend.unwritten -= call.costUsd;
          lost += call.costUsd;
        },
      );
  };
  const client = createHybridApi({
    apiKey: decrypt(settings.yepapiKeyEnc),
    baseUrl: env.HYBRIDAPI_BASE_URL,
    onCall: (call) => {
      // Free and unbilled calls are not worth a row, except failures, which help debugging.
      if (call.ok && call.costUsd === 0) return;
      // A finished media job's charge is logged below, once per job however often it is polled.
      if (call.ok && call.endpoint === "/v1/media/status") return;
      log(call);
    },
  });

  const after: Hooks["after"] = (path, args, result) => {
    if (path === "media.queue") {
      const { jobId } = (result as HybridResult<{ jobId: string }>).data;
      for (const scope of scopes) spendOf(scope).submitted.set(jobId, { amount: reservationFor(path, args), at: Date.now() });
    } else if (path === "media.status") {
      const { data, costUsd, status, ms } = result as HybridResult<{ status: string }>;
      if (data.status !== "completed" && data.status !== "failed") return;
      const jobId = String(args[0]);
      for (const scope of scopes) spendOf(scope).submitted.delete(jobId);
      if (settledJobs.has(jobId)) return;
      settledJobs.add(jobId);
      if (costUsd > 0) log({ endpoint: "/v1/media/status", ok: true, status, costUsd, ms });
    }
  };

  const before: Hooks["before"] = async (path, args) => {
    if (!limits.length) return () => {};
    const spends = await Promise.all(limits.map((limit) => freshSpend(limit.scope)));
    // Read, checked and reserved with no await in between, so calls made together see each other.
    const amount = reservationFor(path, args);
    // A call whose own price would take the month over the limit is refused too: one video
    // clip can cost more than a dollar, so "under the limit when it starts" is not enough.
    limits.forEach((limit, i) => {
      const spent = spendTotal(spends[i]!) + lost;
      if (spent >= limit.budget || spent + amount > limit.budget + 1e-9) throw budgetReached(limit, spent, amount);
    });
    for (const spend of spends) spend.reserved += amount;
    // By the time the call settles it has reported its actual cost (as unwritten).
    return () => {
      for (const spend of spends) spend.reserved -= amount;
    };
  };
  return guarded(client, { before, after });
}

/**
 * Errors that will fail every following call the same way (bad key, no credits, frozen
 * account, budget reached). Background runs stop on these instead of repeating them.
 */
export function isFatalForRun(error: unknown): boolean {
  if (error instanceof AppError) return error.code === "budget_reached";
  if (!isHybridApiError(error)) return false;
  return error.isInvalidKey || error.isAccountFrozen || error.isInsufficientBalance;
}

/**
 * Checks a key without spending anything, by listing the chat models: a free call that answers
 * only to a valid key. 401 means a bad key and 403 a frozen account.
 */
export async function verifyHybridKey(apiKey: string): Promise<{ ok: true; warning?: string } | { ok: false; message: string }> {
  const hybrid = createHybridApi({ apiKey, baseUrl: env.HYBRIDAPI_BASE_URL, maxRetries: 1, timeoutMs: 15_000 });
  try {
    await hybrid.ai.models();
    return { ok: true };
  } catch (error) {
    if (!isHybridApiError(error)) {
      console.warn("HybridAPI key check failed:", error);
      return { ok: false, message: "Could not verify the key. Try again in a moment." };
    }
    if (error.isInvalidKey) return { ok: false, message: "HybridAPI rejected this key. Check that you copied the whole key." };
    if (error.isAccountFrozen) return { ok: false, message: "HybridAPI reports this account as frozen. Contact HybridAPI support." };
    if (error.isInsufficientBalance) return { ok: true, warning: "The key is valid but the account has no credits yet." };
    // Anything else is HybridAPI or the network, not the key. Log what came back, so it can be traced.
    console.warn(`HybridAPI key check: HTTP ${error.status} ${error.code}${error.requestId ? ` (request ${error.requestId})` : ""}: ${error.message}`);
    const why = error.isTimeout ? "did not answer in time" : error.isNetworkError ? "could not be reached" : `answered with an error (${error.status || error.code})`;
    return { ok: false, message: `HybridAPI ${why} while checking the key. Try again in a moment.` };
  }
}

// Maps provider failures to errors the user can act on. Returns null for unknown errors.
export function toAppError(error: unknown): AppError | null {
  if (error instanceof AppError) return error;
  if (!isHybridApiError(error)) return null;
  if (error.isInvalidKey) return new AppError(400, "yepapi_key_invalid", "HybridAPI rejected your API key. Update it in Settings.");
  // Any other refusal is passed on in HybridAPI's words: calling it "frozen" would send people the wrong way.
  if (error.isAccountFrozen && error.code !== "ACCOUNT_FROZEN") return new AppError(402, "yepapi_error", `HybridAPI refused this: ${error.message}`);
  if (error.isAccountFrozen) return new AppError(402, "yepapi_account_frozen", "HybridAPI reports your account as frozen. Contact HybridAPI support.");
  if (error.isInsufficientBalance) {
    return new AppError(402, "yepapi_no_credits", "Your HybridAPI account cannot pay for this. Top up at hybridapi.com, then try again. On a new account, AI models unlock with the first top-up.");
  }
  if (error.code === "MEDIA_JOB_FAILED") return new AppError(502, "generation_failed", `The model could not make this: ${error.message}. You were not charged.`);
  if (error.isValidation) return new AppError(400, "yepapi_validation", `HybridAPI rejected the request: ${error.message}`);
  if (error.isRateLimited) return new AppError(429, "yepapi_rate_limited", "HybridAPI is rate limiting requests. Try again shortly.");
  if (error.isTimeout && error.endpoint === "/v1/media/status") {
    return new AppError(504, "yepapi_timeout", "HybridAPI is taking longer than usual to make this. Render again later: a job that has started is picked up, not paid for twice.");
  }
  if (error.isTimeout) return new AppError(504, "yepapi_timeout", "HybridAPI took too long to respond. You were not charged if the call failed.");
  return new AppError(502, "yepapi_error", `HybridAPI returned an error: ${error.message}`);
}

export const errorMessage = (error: unknown): string => toAppError(error)?.message ?? (error instanceof Error ? error.message : "Unknown error");

export type Cached<T> = { data: T; costUsd: number; cached: boolean; fetchedAt: Date };

// Paid fetches in progress, by user and cache key, so identical lookups made together pay once.
const inFlight = new Map<string, Promise<Cached<unknown>>>();

/**
 * Per-user response cache. Repeating a lookup inside its TTL costs nothing.
 * Keys are per user because the data was bought with that user's credits.
 */
export async function cached<T>(
  userId: string,
  name: string,
  params: unknown,
  ttlSeconds: number,
  refresh: boolean,
  run: () => Promise<{ data: T; costUsd: number; partial?: boolean }>,
): Promise<Cached<T>> {
  const key = `${name}:${createHash("sha256").update(JSON.stringify(params)).digest("hex").slice(0, 32)}`;
  if (!refresh && ttlSeconds > 0) {
    const [hit] = await dataDb
      .select()
      .from(schema.apiCache)
      .where(and(eq(schema.apiCache.userId, userId), eq(schema.apiCache.key, key), gt(schema.apiCache.expiresAt, new Date())))
      .limit(1);
    if (hit) return { data: hit.payload as T, costUsd: 0, cached: true, fetchedAt: hit.createdAt };
  }
  if (ttlSeconds <= 0) return fetchAndStore(userId, key, ttlSeconds, run);
  const flightKey = `${userId}:${key}`;
  const pending = inFlight.get(flightKey) as Promise<Cached<T>> | undefined;
  // Joining a fetch another request is already paying for costs this one nothing.
  if (pending) return pending.then((shared) => ({ ...shared, costUsd: 0, cached: true }));
  const fetching = fetchAndStore(userId, key, ttlSeconds, run).finally(() => inFlight.delete(flightKey));
  inFlight.set(flightKey, fetching);
  return fetching;
}

async function fetchAndStore<T>(
  userId: string,
  key: string,
  ttlSeconds: number,
  run: () => Promise<{ data: T; costUsd: number; partial?: boolean }>,
): Promise<Cached<T>> {
  const result = await run();
  const now = new Date();
  // A partial result (some paid parts failed) is returned once but not reused.
  if (ttlSeconds > 0 && !result.partial) {
    const values = {
      payload: result.data as object,
      costUsd: result.costUsd,
      createdAt: now,
      expiresAt: new Date(now.getTime() + ttlSeconds * 1000),
    };
    await dataDb
      .insert(schema.apiCache)
      .values({ userId, key, ...values })
      .onConflictDoUpdate({ target: [schema.apiCache.userId, schema.apiCache.key], set: values });
  }
  return { data: result.data, costUsd: result.costUsd, cached: false, fetchedAt: now };
}

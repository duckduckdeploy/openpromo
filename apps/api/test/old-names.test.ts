import { expect, it, vi } from "vitest";
import { signUp } from "./client";
import { harness } from "./harness";

/** HybridAPI was called YepAPI until December 2026. Installs and keys from before keep working. */
vi.hoisted(() => {
  process.env.YEPAPI_BASE_URL = process.env.HYBRIDAPI_BASE_URL;
  delete process.env.HYBRIDAPI_BASE_URL;
});

it("takes the old setting, route and key format", async () => {
  const { env } = await import("../src/env");
  expect(env.HYBRIDAPI_BASE_URL).toBe(harness.fake.url);
  const { api } = await signUp();
  const saved = await api.ok("PUT", "/settings/yepapi-key", { apiKey: "yep_sk_test_0123456789" });
  expect(saved).toMatchObject({ hasYepapiKey: true, yepapiKeyHint: "yep_sk_…6789" });
  expect((await api.ok("DELETE", "/settings/yepapi-key")).hasYepapiKey).toBe(false);
});

it("passes on a refusal in HybridAPI's words, and says frozen only when it is", async () => {
  const { toAppError } = await import("../src/lib/hybridapi");
  const { HybridApiError } = await import("@openpromo/hybridapi");
  const refused = (code: string) => toAppError(new HybridApiError("AI models unlock after your first top-up", { status: 403, code, endpoint: "/v1/ai/chat" }))!;
  expect(refused("AI_LOCKED").message).toContain("AI models unlock after your first top-up");
  expect(refused("ACCOUNT_FROZEN").code).toBe("yepapi_account_frozen");
});

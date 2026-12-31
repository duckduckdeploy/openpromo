import { expect, it, vi } from "vitest";
import { getApp } from "./client";

// Read once, when the API starts.
vi.hoisted(() => {
  process.env.ALLOW_SIGNUP = "false";
});

it("ALLOW_SIGNUP=false stops new accounts", async () => {
  const res = await (await getApp()).inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { origin: "http://localhost:3200" },
    payload: { name: "Stranger", email: "stranger@example.test", password: "correct horse battery" },
  });
  expect(res.statusCode).toBeGreaterThanOrEqual(400);
  expect(res.body).toMatch(/sign.?up/i);
});

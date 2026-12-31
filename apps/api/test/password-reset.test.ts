import { expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(process.env, { SMTP_URL: "smtp://127.0.0.1:1", EMAIL_FROM: "OpenPromo <no-reply@example.test>" });
});
const sent = vi.hoisted(() => [] as { from: string; to: string; text: string }[]);
vi.mock("nodemailer", () => ({ createTransport: () => ({ sendMail: async (message: { from: string; to: string; text: string }) => void sent.push(message) }) }));

const { APP_ORIGIN, client, getApp, signUp } = await import("./client");

const post = async (path: string, payload: object) =>
  (await getApp()).inject({ method: "POST", url: `/api/auth/${path}`, headers: { origin: APP_ORIGIN }, payload });

it("emails a reset link that works once and signs the account out", async () => {
  expect(await client({}).ok("GET", "/auth-options")).toEqual({ passwordReset: true });
  const owner = await signUp("Owner");

  // The answer does not say whether the account exists; only a real one gets an email.
  const unknown = await post("request-password-reset", { email: "stranger@example.test" });
  const known = await post("request-password-reset", { email: owner.email });
  expect([unknown.statusCode, unknown.body]).toEqual([200, known.body]);
  expect(sent.map((message) => [message.from, message.to])).toEqual([["OpenPromo <no-reply@example.test>", owner.email]]);
  const link = new URL(sent[0]!.text.match(/https?:\S+/)![0]);
  expect(link.origin + link.pathname).toBe(`${APP_ORIGIN}/reset-password`);

  const token = link.searchParams.get("token");
  expect((await post("reset-password", { token, newPassword: "a second password" })).statusCode).toBe(200);
  expect((await post("reset-password", { token, newPassword: "a third password" })).statusCode).toBe(400);
  expect((await owner.api.get("/me")).status).toBe(401);
  expect((await post("sign-in/email", { email: owner.email, password: "a second password" })).statusCode).toBe(200);
});

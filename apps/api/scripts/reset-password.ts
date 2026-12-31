/**
 * Sets a new password for an account whose owner is locked out. OpenPromo sends no email, so
 * whoever runs the server does this:
 *
 *   docker compose exec api node_modules/.bin/tsx scripts/reset-password.ts person@example.com
 *
 * Prints a generated password (change it in Settings afterwards) and signs the account out everywhere.
 */
import { randomBytes } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { dataPool, db, pool, schema } from "../src/db";

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error("Give the account's email address: reset-password.ts person@example.com");
  process.exit(1);
}

const [user] = await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, email)).limit(1);
const password = randomBytes(12).toString("base64url");
const updated = user
  ? await db
      .update(schema.account)
      .set({ password: await hashPassword(password) })
      .where(and(eq(schema.account.userId, user.id), eq(schema.account.providerId, "credential")))
      .returning({ id: schema.account.id })
  : [];
if (user && updated.length) {
  await db.delete(schema.session).where(eq(schema.session.userId, user.id));
  console.log(`New password for ${email}: ${password}`);
} else {
  console.error(`No account with a password for ${email}.`);
  process.exitCode = 1;
}
await Promise.all([pool.end(), dataPool.end()]);

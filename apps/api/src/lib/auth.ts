import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { db, schema } from "../db";
import { env } from "../env";
import { canSendMail, sendMail } from "./mail";

// The app proxies /api/* to this server, so auth cookies are first-party to APP_URL.
export const auth = betterAuth({
  baseURL: env.APP_URL,
  basePath: "/api/auth",
  secret: env.AUTH_SECRET,
  trustedOrigins: [env.APP_URL],
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.user,
      session: schema.session,
      account: schema.account,
      verification: schema.verification,
    },
  }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    disableSignUp: env.ALLOW_SIGNUP === "false",
    revokeSessionsOnPasswordReset: true,
    ...(canSendMail
      ? {
          sendResetPassword: async ({ user, token }: { user: { email: string }; token: string }) => {
            const link = `${env.APP_URL.replace(/\/+$/, "")}/reset-password?token=${encodeURIComponent(token)}`;
            // Not awaited: a slower answer for addresses that have an account would give them away.
            void sendMail({
              to: user.email,
              subject: "Reset your OpenPromo password",
              text: `Choose a new password for OpenPromo:\n\n${link}\n\nThe link works for one hour. If you did not ask for it, ignore this email: your password stays the same.\n`,
            }).catch((error: unknown) => console.error("Could not send a password reset email:", error instanceof Error ? error.message : error));
          },
        }
      : {}),
  },
  session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
  // Sign-in rate limits key on the visitor's address. Behind an edge proxy that is the header it
  // sets (CLIENT_IP_HEADER); without one, every visitor would share a single bucket.
  ...(env.CLIENT_IP_HEADER ? { advanced: { ipAddress: { ipAddressHeaders: [env.CLIENT_IP_HEADER.toLowerCase()] } } } : {}),
});

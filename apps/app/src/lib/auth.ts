import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

export type Me = {
  user: { id: string; email: string; name: string };
  settings: { hasYepapiKey: boolean; yepapiKeyHint: string | null; yepapiKeyCheckedAt: string | null; monthlyBudgetUsd: number | null; agency: { name: string | null; website: string | null; logo: string | null } };
  /** This install's agent endpoint and docs, for the agent setup prompt. */
  links?: { mcpUrl: string; docsUrl: string };
};

export const signIn = (email: string, password: string) =>
  api("/auth/sign-in/email", { method: "POST", body: { email, password } });

export const signUp = (name: string, email: string, password: string) =>
  api("/auth/sign-up/email", { method: "POST", body: { name, email, password } });

/** Whether this install can email password reset links. */
export const useAuthOptions = () =>
  useQuery({ queryKey: ["auth-options"], queryFn: () => api<{ passwordReset: boolean }>("/auth-options"), staleTime: 60_000 });

export const requestPasswordReset = (email: string) => api("/auth/request-password-reset", { method: "POST", body: { email } });

export const resetPassword = (token: string, newPassword: string) => api("/auth/reset-password", { method: "POST", body: { token, newPassword } });

/** Also signs out every other browser. */
export const changePassword = (currentPassword: string, newPassword: string) =>
  api("/auth/change-password", { method: "POST", body: { currentPassword, newPassword, revokeOtherSessions: true } });

export const deleteAccount = (password: string) => api("/account/delete", { method: "POST", body: { password } });

export const signOut = () => api("/auth/sign-out", { method: "POST", body: {} });

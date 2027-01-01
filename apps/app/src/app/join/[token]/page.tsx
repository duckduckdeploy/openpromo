"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Logo } from "@/components/logo";
import { Button, Card, ErrorNote, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { useMe } from "@/lib/hooks";

type Invitation = { project: string; role: "editor" | "viewer"; from: string };

/** Opened from an invitation link. Joining needs an account, so it asks to sign in first. */
export default function JoinPage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useMe();
  const invitation = useQuery({ queryKey: ["join", token], queryFn: () => api<Invitation>(`/join/${token}`), retry: false });
  const join = useMutation({
    mutationFn: () => api<{ projectId: string }>(`/join/${token}`, { method: "POST", body: {} }),
    onSuccess: ({ projectId }) => {
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      router.push(`/p/${projectId}`);
    },
  });
  const next = `?next=${encodeURIComponent(`/join/${token}`)}`;
  return (
    <main className="mx-auto grid min-h-dvh max-w-md place-items-center px-4">
      <div className="w-full">
        <div className="mb-6 text-lg">
          <Logo />
        </div>
        {invitation.isPending || me.isPending ? (
          <Spinner />
        ) : invitation.error ? (
          <ErrorNote error={invitation.error} />
        ) : (
          <Card className="space-y-4 p-6">
            <h1 className="font-display text-xl font-semibold">Join {invitation.data.project}</h1>
            <p className="text-sm text-muted">
              {invitation.data.from || "Someone"} invites you as {invitation.data.role === "editor" ? "an editor: you can change everything and make posts." : "a viewer: you can look at everything and download it."}
            </p>
            {me.data ? (
              <>
                <Button variant="primary" loading={join.isPending} onClick={() => join.mutate()}>
                  Join as {me.data.user.email}
                </Button>
                <ErrorNote error={join.error} />
              </>
            ) : (
              <div className="flex gap-2">
                <Link href={`/sign-in${next}`} className="rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-fg">
                  Sign in to join
                </Link>
                <Link href={`/sign-up${next}`} className="rounded-md border border-line px-3 py-2 text-sm font-medium hover:bg-sunken">
                  Create an account
                </Link>
              </div>
            )}
          </Card>
        )}
      </div>
    </main>
  );
}

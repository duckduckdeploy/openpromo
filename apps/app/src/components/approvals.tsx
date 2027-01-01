"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Trash2 } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { api, dateOnly } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { type ApprovalStatus, useApprovals } from "@/lib/hooks";
import { ConfirmDialog } from "./confirm-dialog";
import { Badge, Button, Card, CardHeader, ErrorNote, Input } from "./ui";

const LABELS: Record<ApprovalStatus, { label: string; tone: "neutral" | "pos" | "warn" }> = {
  waiting: { label: "Waiting for client", tone: "neutral" },
  approved: { label: "Approved", tone: "pos" },
  changes: { label: "Changes asked", tone: "warn" },
};

/** `client`: as the client reads it. */
export const ApprovalBadge = ({ status, client }: { status: ApprovalStatus; client?: boolean }) => <Badge tone={LABELS[status].tone}>{client && status === "waiting" ? "Waiting for you" : LABELS[status].label}</Badge>;

type Created = { url: string; posts: unknown[]; leftOut: { title: string; state: string }[] };

/** Makes an approval page for some days or some creations. */
export function useAskApproval(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { from: string; to: string; title?: string } | { creationIds: string[]; title?: string }) => api<Created>(`/projects/${projectId}/approvals`, { method: "POST", body }),
    onSuccess: () => {
      for (const key of ["approvals", "calendar"]) void queryClient.invalidateQueries({ queryKey: [key, projectId] });
      void queryClient.invalidateQueries({ queryKey: ["creation"] });
    },
  });
}

/** The address to send, with a copy button. */
export function ShareLink({ url, label = "Link for the client", plain }: { url: string; label?: string; /** Not an address: only copied. */ plain?: boolean }) {
  const id = useId();
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <Input id={id} readOnly value={url} onFocus={(e) => e.currentTarget.select()} aria-label={label} className="min-w-0 flex-1 font-mono text-xs" />
      <Button
        size="sm"
        onClick={async () => {
          setCopied(await copyText(url, id));
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />} {copied ? "Copied" : "Copy"}
      </Button>
      {!plain && (
        <a href={url} target="_blank" rel="noreferrer" className="text-muted hover:text-ink" aria-label="Open the link">
          <ExternalLink className="size-4" aria-hidden />
        </a>
      )}
    </div>
  );
}

/** Shown once a page was made: send it yourself, and what is not on it. */
export function ApprovalCreated({ created }: { created: Created }) {
  return (
    <Card className="mb-4 space-y-2 p-4">
      <p role="status" className="text-[13px]">
        A page with {created.posts.length} {created.posts.length === 1 ? "post" : "posts"} is ready. Send this link to your client; they need no account.
        {created.leftOut.length > 0 && <span className="text-muted"> Left out: {created.leftOut.map((p) => `${p.title} (${p.state})`).join(", ")}.</span>}
      </p>
      <ShareLink url={created.url} />
    </Card>
  );
}

/** Every approval page of a project, with the client's answers. */
export function ApprovalLinks({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const links = useApprovals(projectId);
  const [closing, setClosing] = useState<string | null>(null);
  const close = useMutation({
    mutationFn: (id: string) => api(`/approvals/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      setClosing(null);
      for (const key of ["approvals", "calendar"]) void queryClient.invalidateQueries({ queryKey: [key, projectId] });
    },
  });
  if (links.error) return <ErrorNote error={links.error} />;
  if (!links.data?.length) return null;
  return (
    <Card className="mt-6">
      <CardHeader title="Client approval" description="What your client said. A post you change after that waits for a new answer." />
      <ul className="divide-y divide-line">
        {links.data.map((link) => (
          <li key={link.id} className="space-y-3 px-4 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <p className="font-semibold">{link.title}</p>
              <p className="text-xs text-muted">
                {new Date(link.expiresAt) < new Date() ? "Expired" : "Works until"} {dateOnly(link.expiresAt)}
              </p>
              <ShareLink url={link.url} />
              <Button size="sm" variant="ghost" onClick={() => setClosing(link.id)} aria-label={`Close ${link.title}`}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
            <ul className="space-y-1.5">
              {link.posts.map((post) => (
                <li key={post.creationId} className="flex flex-wrap items-baseline gap-2 text-[13px]">
                  <ApprovalBadge status={post.status} />
                  <Link href={`/p/${projectId}/c/${post.creationId}`} className="font-medium hover:text-accent-text">
                    {post.title}
                  </Link>
                  {post.comment && (
                    <span className="text-muted">
                      {post.reviewer}: “{post.comment}”
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <ConfirmDialog open={closing !== null} onClose={() => setClosing(null)} onConfirm={() => closing && close.mutate(closing)} title="Close this approval page?" confirmLabel="Close page" danger pending={close.isPending} error={close.error}>
        <p>The link stops working and the client&apos;s answers on it are deleted. Your posts stay.</p>
      </ConfirmDialog>
    </Card>
  );
}

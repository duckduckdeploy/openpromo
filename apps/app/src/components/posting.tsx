"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Send } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, dateTime } from "@/lib/api";
import { ShareLink } from "./approvals";
import { ConfirmDialog } from "./confirm-dialog";
import { Badge, Button, Card, CardHeader, ErrorNote, Field, Input, Select, Spinner } from "./ui";

type Hook = { url: string; secret: string; time: string; timezone: string; onlyApproved: boolean; startsOn: string };
type Delivery = { id: string; creationId: string; title: string; status: "pending" | "sent" | "failed"; attempts: number; error: string | null; sentAt: string | null; nextAttemptAt: string };
type Posting = { active: boolean; webhook: Hook | null; deliveries: Delivery[] };

const usePosting = (projectId: string) =>
  useQuery({ queryKey: ["posting", projectId], queryFn: () => api<Posting>(`/projects/${projectId}/posting`), refetchInterval: (q) => (q.state.data?.deliveries.some((d) => d.status === "pending") ? 15_000 : false) });

const TONE = { pending: "neutral", sent: "pos", failed: "neg" } as const;
const WORDS = { pending: "Waiting to send", sent: "Handed over", failed: "Failed" } as const;
const ownZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function Settings({ projectId, hook }: { projectId: string; hook: Hook | null }) {
  const queryClient = useQueryClient();
  const [url, setUrl] = useState(hook?.url ?? "");
  const [time, setTime] = useState(hook?.time ?? "09:00");
  const [timezone, setTimezone] = useState(hook?.timezone ?? ownZone());
  const [onlyApproved, setOnlyApproved] = useState(hook?.onlyApproved ?? false);
  const [removing, setRemoving] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["posting", projectId] });
  const save = useMutation({ mutationFn: () => api<Hook>(`/projects/${projectId}/posting`, { method: "PUT", body: { url, time, timezone, onlyApproved } }), onSuccess: refresh });
  const test = useMutation({ mutationFn: () => api(`/projects/${projectId}/posting/test`, { method: "POST", body: {} }) });
  const remove = useMutation({
    mutationFn: () => api(`/projects/${projectId}/posting`, { method: "DELETE" }),
    onSuccess: () => {
      setRemoving(false);
      setUrl("");
      return refresh();
    },
  });
  const zones = [...new Set([timezone, ownZone(), ...Intl.supportedValuesOf("timeZone")])];
  return (
    <form
      className="space-y-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_120px_230px] lg:items-end">
        <Field label="Webhook address of your tool">
          <Input type="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-n8n.example/webhook/…" className="font-mono text-xs" />
        </Field>
        <Field label="Send from">
          <Input type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
        <Field label="Time zone">
          <Select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z.replaceAll("_", " ")}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={onlyApproved} onChange={(e) => setOnlyApproved(e.target.checked)} className="accent-[var(--color-accent)]" /> Only send posts a client approved. Without this, posts no client was asked about are sent too.
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" loading={save.isPending}>
          Save
        </Button>
        {hook && (
          <>
            <Button loading={test.isPending} onClick={() => test.mutate()}>
              Send a test
            </Button>
            <Button variant="ghost" onClick={() => setRemoving(true)}>
              Turn off
            </Button>
          </>
        )}
        <span role="status" className="text-[13px] text-muted">
          {test.isSuccess ? "Your tool took the test." : hook && save.isSuccess ? `Saved. Posts planned from ${hook.startsOn} are sent.` : ""}
        </span>
      </div>
      {hook && (
        <div>
          <p className="mb-1.5 text-[13px] font-medium">Secret, to check that a message comes from OpenPromo</p>
          <ShareLink url={hook.secret} label="Signing secret" plain />
        </div>
      )}
      <ErrorNote error={save.error ?? test.error} />
      <ConfirmDialog open={removing} onClose={() => setRemoving(false)} onConfirm={() => remove.mutate()} title="Turn off posting?" confirmLabel="Turn off" danger pending={remove.isPending} error={remove.error}>
        <p>Nothing more is sent. Setting it up again makes a new secret.</p>
      </ConfirmDialog>
    </form>
  );
}

/** Where finished posts are handed over, and what was sent. */
export function PostingPanel({ projectId, owner, onClose }: { projectId: string; owner: boolean; onClose: () => void }) {
  const posting = usePosting(projectId);
  return (
    <Card className="mb-4">
      <CardHeader
        title="Posting"
        description="On its day, each finished post is sent to a tool that posts it, such as n8n, Zapier or Make. Posts a client was asked about wait until they approve."
        action={
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        }
      />
      {posting.isPending ? (
        <Spinner />
      ) : posting.error ? (
        <ErrorNote error={posting.error} />
      ) : (
        <>
          {owner ? <Settings key={String(posting.data.active)} projectId={projectId} hook={posting.data.webhook} /> : <p className="p-4 text-[13px] text-muted">{posting.data.active ? "Posting is on." : "Posting is off."} The project&apos;s owner sets it up.</p>}
          {posting.data.deliveries.length > 0 && (
            <ul className="divide-y divide-line border-t border-line">
              {posting.data.deliveries.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-2 text-[13px]">
                  <Badge tone={TONE[d.status]}>{WORDS[d.status]}</Badge>
                  <Link href={`/p/${projectId}/c/${d.creationId}`} className="font-medium hover:text-accent-text">
                    {d.title}
                  </Link>
                  <span className="text-muted">{d.sentAt ? dateTime(d.sentAt) : d.status === "pending" && d.attempts > 0 ? `${d.error} Next try ${dateTime(d.nextAttemptAt)}.` : d.error}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

/** Hands one finished post over now. Shown only once posting is set up. */
export function SendNow({ projectId, creationId, ready }: { projectId: string; creationId: string; ready: boolean }) {
  const queryClient = useQueryClient();
  const posting = usePosting(projectId);
  const [asking, setAsking] = useState(false);
  const before = posting.data?.deliveries.find((d) => d.creationId === creationId);
  const send = useMutation({
    mutationFn: () => api<Delivery>(`/creations/${creationId}/send`, { method: "POST", body: {} }),
    onSuccess: () => {
      setAsking(false);
      return queryClient.invalidateQueries({ queryKey: ["posting", projectId] });
    },
  });
  if (!posting.data?.active) return null;
  return (
    <Card className="p-4">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-[13px]" role="status">
          {before ? `${WORDS[before.status]}${before.sentAt ? ` ${dateTime(before.sentAt)}` : ""}. ${before.error ?? ""}` : ready ? "It is sent to your posting tool on the day it is planned for." : "Render it, and it is sent to your posting tool on the day it is planned for."}
        </p>
        <Button size="sm" disabled={!ready} onClick={() => setAsking(true)}>
          <Send className="size-4" aria-hidden /> Send now
        </Button>
      </div>
      <ConfirmDialog open={asking} onClose={() => setAsking(false)} onConfirm={() => send.mutate()} title={before?.status === "sent" ? "Send it again?" : "Send it now?"} confirmLabel="Send" pending={send.isPending} error={send.error}>
        <p>Your posting tool gets the post now and may publish it straight away{before?.status === "sent" ? ", a second time" : ""}.</p>
      </ConfirmDialog>
    </Card>
  );
}

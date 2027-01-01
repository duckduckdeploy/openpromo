"use client";

import { CREATION_TYPES, type CreationType, MEDIA_QUALITY, MEDIA_QUALITY_KEYS, type MediaQuality } from "@openpromo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, usd } from "@/lib/api";
import { planActive, type PlanEstimate, usePlan } from "@/lib/hooks";
import { ProgressBar } from "./media";
import { Button, Card, ErrorNote, Field, Input, Select, Spinner } from "./ui";

type Range = { projectId: string; from: string; to: string; onClose: () => void };

const useRefreshCalendar = (projectId: string) => {
  const queryClient = useQueryClient();
  return () => {
    for (const key of ["plan", "calendar", "ideas", "creations"]) void queryClient.invalidateQueries({ queryKey: [key, projectId] });
  };
};

/** Choose how many posts a week, see the price, approve once. */
export function MakeMonth({ projectId, from, to, onClose }: Range) {
  const refresh = useRefreshCalendar(projectId);
  const plan = usePlan(projectId);
  const [perWeek, setPerWeek] = useState(3);
  const [types, setTypes] = useState<CreationType[]>(Object.keys(CREATION_TYPES) as CreationType[]);
  const [notes, setNotes] = useState("");
  const quote = useQuery({
    queryKey: ["plan-estimate", projectId, from, to, perWeek],
    queryFn: () => api<{ estimate: PlanEstimate }>(`/projects/${projectId}/plan`, { query: { from, to, perWeek } }),
    staleTime: 0,
  });
  const estimate = quote.data?.estimate;
  const make = useMutation({
    mutationFn: () => api(`/projects/${projectId}/plan`, { method: "POST", body: { from, to, perWeek, types: types.length === Object.keys(CREATION_TYPES).length ? [] : types, notes, maxUsd: estimate!.maxUsd } }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Card className="mb-4 space-y-4 p-4">
      <div className="grid gap-4 sm:grid-cols-[140px_minmax(0,1fr)]">
        <Field label="Posts a week">
          <Select value={perWeek} onChange={(e) => setPerWeek(Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6, 7].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Anything to use? (optional)">
          <Input value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Valentine's boxes from the 8th, closed on the 15th" />
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium">Kinds of post</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[13px]">
          {(Object.keys(CREATION_TYPES) as CreationType[]).map((t) => (
            <label key={t} className="flex items-center gap-1.5">
              <input type="checkbox" checked={types.includes(t)} onChange={(e) => setTypes(e.target.checked ? [...types, t] : types.filter((x) => x !== t))} />
              {CREATION_TYPES[t].label}
            </label>
          ))}
        </div>
      </fieldset>
      {estimate && (
        <p className="text-[13px] text-muted" role="status">
          {estimate.posts
            ? `${estimate.posts} ${estimate.posts === 1 ? "post" : "posts"} on days that have none yet. Writing them costs about ${usd(estimate.usd)}, and never more than ${usd(estimate.maxUsd)}. You get drafts to check; making the pictures and videos is a separate step with its own price.`
            : "Every posting day left in this month already has a post."}
        </p>
      )}
      <div className="flex gap-2">
        <Button variant="primary" loading={make.isPending} disabled={!estimate?.posts || quote.isFetching || types.length === 0 || planActive(plan.data?.latest)} onClick={() => make.mutate()}>
          <Sparkles className="size-4" aria-hidden /> {estimate?.posts ? `Write ${estimate.posts} ${estimate.posts === 1 ? "post" : "posts"} for up to ${usd(estimate.maxUsd)}` : "Write posts"}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      <ErrorNote error={make.error ?? quote.error} />
    </Card>
  );
}

/** How far the running month is; the calendar fills as posts are written. */
export function PlanProgress({ projectId }: { projectId: string }) {
  const refresh = useRefreshCalendar(projectId);
  const plan = usePlan(projectId).data?.latest;
  const active = planActive(plan);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const seen = useRef<string>(undefined);
  const now = plan ? `${plan.id}:${plan.status}:${plan.written}:${plan.spentUsd}` : undefined;
  useEffect(() => {
    if (seen.current && now !== seen.current) refresh();
    seen.current = now;
  });
  const stop = useMutation({ mutationFn: () => api(`/plans/${plan!.id}/stop`, { method: "POST", body: {} }), onSuccess: refresh });
  if (!plan || (!active && (!plan.error || dismissed === plan.id))) return null;
  return (
    <Card className="mb-4 flex flex-wrap items-center gap-4 p-4">
      <div className="min-w-60 flex-1">
        {active ? (
          <ProgressBar value={(plan.written / plan.total) * 100} label={`Writing your posts: ${plan.written} of ${plan.total} done, ${usd(plan.spentUsd)} spent`} />
        ) : (
          <p className="text-[13px]" role="status">
            {plan.written} of {plan.total} posts were written. {plan.error}
          </p>
        )}
      </div>
      {active ? (
        <Button size="sm" loading={stop.isPending} onClick={() => stop.mutate()}>
          Stop
        </Button>
      ) : (
        <Button size="sm" variant="ghost" onClick={() => setDismissed(plan.id)}>
          Dismiss
        </Button>
      )}
      <ErrorNote error={stop.error} />
    </Card>
  );
}

type RenderQuote = { posts: { id: string; title: string; usd: number }[]; leftOut: { id: string; title: string; reason: string }[]; usd: number };

/** Render every planned post that is not rendered yet, after showing the price. */
export function RenderMonth({ projectId, from, to, onClose }: Range) {
  const refresh = useRefreshCalendar(projectId);
  const [quality, setQuality] = useState<MediaQuality | "">("");
  const quote = useQuery({
    queryKey: ["render-estimate", projectId, from, to, quality],
    queryFn: () => api<RenderQuote>(`/projects/${projectId}/renders/estimate`, { query: { from, to, mediaQuality: quality || undefined } }),
    staleTime: 0,
  });
  const start = useMutation({
    mutationFn: () => api<{ started: string[]; leftOut: RenderQuote["leftOut"] }>(`/projects/${projectId}/renders`, { method: "POST", body: { from, to, mediaQuality: quality || undefined, maxUsd: quote.data!.usd } }),
    onSuccess: refresh,
  });
  const count = quote.data?.posts.length ?? 0;
  const leftOut = start.data?.leftOut ?? quote.data?.leftOut ?? [];
  return (
    <Card className="mb-4 space-y-3 p-4">
      {start.data ? (
        <p className="text-[13px]" role="status">
          Rendering {start.data.started.length} {start.data.started.length === 1 ? "post" : "posts"}. They appear here as they finish.
        </p>
      ) : quote.isPending ? (
        <Spinner />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-60 flex-1 text-[13px]" role="status">
            {count ? `${count} planned ${count === 1 ? "creation has" : "creations have"} no current render. ${quote.data?.usd ? `Making the files costs about ${usd(quote.data.usd)}.` : "Making the files costs nothing: there are no AI pictures, clips or voices to make."}` : "Every creation planned this month is rendered. Ideas have to be made first."}
          </p>
          <div className="w-44">
          <Select value={quality} onChange={(e) => setQuality(e.target.value as MediaQuality | "")} aria-label="Quality of AI pictures and clips" title={quality ? MEDIA_QUALITY[quality].description : undefined}>
            <option value="">Quality as set in each</option>
            {MEDIA_QUALITY_KEYS.map((q) => (
              <option key={q} value={q}>
                {MEDIA_QUALITY[q].label}
              </option>
            ))}
          </Select>
          </div>
          <Button variant="primary" loading={start.isPending} disabled={!count || quote.isFetching} onClick={() => start.mutate()}>
            {quote.data?.usd ? `Render for about ${usd(quote.data.usd)}` : "Render"}
          </Button>
        </div>
      )}
      {leftOut.length > 0 && <p className="text-[13px] text-muted">Left out: {leftOut.map((p) => `${p.title} (${p.reason})`).join("; ")}</p>}
      <ErrorNote error={start.error ?? quote.error} />
      <Button size="sm" variant="ghost" onClick={onClose}>
        Close
      </Button>
    </Card>
  );
}

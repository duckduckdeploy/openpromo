"use client";

import { CREATION_TYPES, offerRuns } from "@openpromo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarHeart, ChevronLeft, ChevronRight, Clapperboard, Download, Lightbulb, Send, Sparkles, UserCheck, Wand2, X } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { type DragEvent, useEffect, useState } from "react";
import { ApprovalBadge, ApprovalCreated, ApprovalLinks, useAskApproval } from "@/components/approvals";
import { CreationStatusBadge } from "@/components/media";
import { LocalDates } from "@/components/local-dates";
import { MakeMonth, PlanProgress, RenderMonth } from "@/components/make-month";
import { PostingPanel } from "@/components/posting";
import { Badge, Button, Card, CardHeader, cx, ErrorNote, Field, Input, PageHeader, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { assetUrl, type CalendarEntry, type Creation, useCalendar, useCreations, useIdeas, useLocalDates, useProject } from "@/lib/hooks";
import { addMonths, firstWeekday, lastDay, monthGrid, today } from "@/lib/month";

/** What is dragged or selected: an entry on the calendar, or one that has no day yet. */
type Post = Pick<CalendarEntry, "kind" | "id" | "title" | "type"> & { plannedFor: string | null };

const DRAG_TYPE = "application/x-openpromo-post";
const dayLabel = (day: string, options: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });

function PostChip({ post, poster, status, selected, onSelect }: { post: Post; poster?: string | null; status?: string; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(post));
        e.dataTransfer.effectAllowed = "move";
      }}
      onClick={onSelect}
      aria-pressed={selected}
      title={post.title}
      className={cx(
        "flex w-full cursor-grab items-center gap-1.5 rounded-md border p-1 text-left text-xs active:cursor-grabbing",
        post.kind === "idea" ? "border-dashed" : "border-solid",
        selected ? "border-accent bg-accent-soft" : "border-line bg-surface hover:border-edge",
      )}
    >
      {poster ? (
        <img src={assetUrl(poster)} alt="" loading="lazy" draggable={false} className="size-7 shrink-0 rounded object-cover" />
      ) : (
        <span className="grid size-7 shrink-0 place-items-center rounded bg-sunken text-muted">{post.kind === "idea" ? <Lightbulb className="size-3.5" aria-hidden /> : <Wand2 className="size-3.5" aria-hidden />}</span>
      )}
      <span className="min-w-0">
        <span className="line-clamp-1 font-medium">{post.title}</span>
        <span className="block truncate text-[11px] text-muted">
          {CREATION_TYPES[post.type].label}
          {post.kind === "idea" ? " idea" : status}
        </span>
      </span>
    </button>
  );
}

/** The selected post: open it, or give it a day without dragging. */
function SelectedPost({ post, projectId, entry, onMove, onClose }: { post: Post; projectId: string; entry?: CalendarEntry; onMove: (date: string | null) => void; onClose: () => void }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const make = useMutation({
    mutationFn: () => api<Creation>(`/projects/${projectId}/creations`, { method: "POST", body: { type: post.type, ideaId: post.id } }),
    onSuccess: (creation) => {
      for (const key of ["ideas", "creations", "calendar"]) void queryClient.invalidateQueries({ queryKey: [key, projectId] });
      router.push(`/p/${projectId}/c/${creation.id}`);
    },
  });
  return (
    <Card className="mb-4 p-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <Badge tone="accent">{CREATION_TYPES[post.type].label}</Badge>
            {post.kind === "idea" ? <Badge>Idea</Badge> : entry?.kind === "creation" ? <CreationStatusBadge status={entry.status} /> : null}
            {entry?.channel && <Badge>{entry.channel}</Badge>}
            {entry?.kind === "creation" && entry.approval && <ApprovalBadge status={entry.approval} />}
          </div>
          <p className="truncate font-display text-base font-semibold">{post.title}</p>
        </div>
        <Field label="Post on">
          <Input type="date" value={post.plannedFor ?? ""} onChange={(e) => e.target.value && onMove(e.target.value)} className="w-44" />
        </Field>
        {post.plannedFor && <Button onClick={() => onMove(null)}>Take off calendar</Button>}
        {post.kind === "idea" ? (
          <Button variant="primary" loading={make.isPending} onClick={() => make.mutate()}>
            <Wand2 className="size-4" aria-hidden /> Make it
          </Button>
        ) : (
          <Link href={`/p/${projectId}/c/${post.id}`} className="inline-flex h-9 items-center rounded-md bg-accent px-3 text-[13px] font-medium text-accent-fg hover:bg-accent-hover">
            Open
          </Link>
        )}
        <Button variant="ghost" onClick={onClose} aria-label="Close">
          <X className="size-4" aria-hidden />
        </Button>
      </div>
      {make.isPending && <p className="mt-2 text-xs text-muted">Writing it… this takes 10–30 seconds.</p>}
      {make.error && <ErrorNote error={make.error} />}
    </Card>
  );
}

function Calendar({ projectId, start, weekday }: { projectId: string; start: string; weekday: number }) {
  const queryClient = useQueryClient();
  const [month, setMonth] = useState(start.slice(0, 7));
  const [selected, setSelected] = useState<Post | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const days = monthGrid(month, weekday);
  const calendar = useCalendar(projectId, days[0]!, days.at(-1)!);
  const dates = useLocalDates(projectId, days[0]!, days.at(-1)!);
  const project = useProject(projectId);
  const ideas = useIdeas(projectId);
  const creations = useCreations(projectId);

  const move = useMutation({
    mutationFn: ({ post, date }: { post: Post; date: string | null }) => api(post.kind === "idea" ? `/ideas/${post.id}` : `/creations/${post.id}`, { method: "PATCH", body: { plannedFor: date } }),
    onSuccess: async (_, { post, date }) => {
      setSelected((now) => (now?.id === post.id ? { ...now, plannedFor: date } : now));
      await Promise.all(["calendar", post.kind === "idea" ? "ideas" : "creations"].map((key) => queryClient.invalidateQueries({ queryKey: [key, projectId] })));
    },
  });
  const ask = useAskApproval(projectId);
  const [panel, setPanel] = useState<"make" | "render" | "dates" | "posting" | null>(null);
  // The days of the month that are still to come.
  const from = start.startsWith(month) ? start : `${month}-01`;
  const past = lastDay(month) < start;
  // Asked for first, so that posts left out of the zip are not missed.
  const exporting = useMutation({
    mutationFn: async (of: string) => {
      const range = { from: `${of}-01`, to: lastDay(of) };
      const { posts } = await api<{ posts: { title: string; state: string; files: string[] }[] }>(`/projects/${projectId}/export`, { query: range });
      if (posts.some((p) => p.files.length)) window.location.assign(`/api/projects/${projectId}/export.zip?${new URLSearchParams(range)}`);
      return { month: of, sent: posts.filter((p) => p.files.length).length, left: posts.filter((p) => !p.files.length) };
    },
  });
  const exported = exporting.data?.month === month ? exporting.data : undefined;
  // While a move is saved, the post is shown where it was dropped.
  const moving = move.isPending ? move.variables : undefined;
  const entries = (calendar.data ?? []).map((e) => (moving?.date && moving.post.id === e.id ? { ...e, plannedFor: moving.date } : e)).filter((e) => !(moving && !moving.date && moving.post.id === e.id));
  const unplanned: Post[] = [
    ...(creations.data ?? []).filter((c) => !c.plannedFor).map((c) => ({ kind: "creation" as const, id: c.id, title: c.title, type: c.type, plannedFor: null })),
    ...(ideas.data ?? []).filter((i) => i.status === "new" && !i.plannedFor).map((i) => ({ kind: "idea" as const, id: i.id, title: i.title, type: i.type, plannedFor: null })),
  ].filter((p) => p.id !== moving?.post.id);

  /** Makes an element take a dropped post. */
  const dropOn = (key: string, date: string | null) => {
    const accept = (e: DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      setOver(key);
    };
    return {
      // Entering has to be accepted as well, or a quick drop right after it is refused.
      onDragEnter: accept,
      onDragOver: accept,
      onDragLeave: (e: DragEvent) => {
        // Moving onto a post inside the day is not leaving it.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((now) => (now === key ? null : now));
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        setOver(null);
        const data = e.dataTransfer.getData(DRAG_TYPE);
        if (!data) return;
        const post = JSON.parse(data) as Post;
        if (post.plannedFor !== date) move.mutate({ post, date });
      },
    };
  };
  const chip = (post: Post, entry?: CalendarEntry) => (
    <PostChip
      key={post.id}
      post={post}
      poster={entry?.kind === "creation" ? entry.posterAssetId : null}
      status={entry?.kind !== "creation" ? undefined : entry.approval === "approved" ? " · approved" : entry.approval === "changes" ? " · changes asked" : entry.status === "done" ? " · rendered" : ""}
      selected={selected?.id === post.id}
      onSelect={() => setSelected(selected?.id === post.id ? null : post)}
    />
  );
  const asPost = (e: CalendarEntry): Post => ({ kind: e.kind, id: e.id, title: e.title, type: e.type, plannedFor: e.plannedFor });

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => setMonth(addMonths(month, -1))} aria-label="Previous month">
          <ChevronLeft className="size-4" aria-hidden />
        </Button>
        <Button size="sm" onClick={() => setMonth(addMonths(month, 1))} aria-label="Next month">
          <ChevronRight className="size-4" aria-hidden />
        </Button>
        <h2 className="font-display text-base font-semibold" aria-live="polite">
          {dayLabel(`${month}-01`, { month: "long", year: "numeric" })}
        </h2>
        {month !== start.slice(0, 7) && (
          <Button size="sm" variant="ghost" onClick={() => setMonth(start.slice(0, 7))}>
            Today
          </Button>
        )}
        <Button size="sm" className="ml-auto" disabled={!dates.data} aria-expanded={panel === "dates"} onClick={() => setPanel(panel === "dates" ? null : "dates")}>
          <CalendarHeart className="size-4" aria-hidden /> Local dates
        </Button>
        <Button size="sm" disabled={past} aria-expanded={panel === "make"} onClick={() => setPanel(panel === "make" ? null : "make")}>
          <Sparkles className="size-4" aria-hidden /> Make a month
        </Button>
        <Button size="sm" aria-expanded={panel === "render"} onClick={() => setPanel(panel === "render" ? null : "render")}>
          <Clapperboard className="size-4" aria-hidden /> Render month
        </Button>
        <Button size="sm" loading={ask.isPending} onClick={() => ask.mutate({ from: `${month}-01`, to: lastDay(month) })}>
          <UserCheck className="size-4" aria-hidden /> Ask for approval
        </Button>
        <Button size="sm" loading={exporting.isPending} onClick={() => exporting.mutate(month)}>
          <Download className="size-4" aria-hidden /> Export month
        </Button>
        <Button size="sm" aria-expanded={panel === "posting"} onClick={() => setPanel(panel === "posting" ? null : "posting")}>
          <Send className="size-4" aria-hidden /> Posting
        </Button>
      </div>
      <PlanProgress projectId={projectId} />
      {panel === "make" && !past && <MakeMonth key={month} projectId={projectId} from={from} to={lastDay(month)} onClose={() => setPanel(null)} />}
      {panel === "dates" && dates.data && <LocalDates projectId={projectId} dates={{ ...dates.data, occasions: dates.data.occasions.filter((o) => o.date.startsWith(month)) }} today={start} onClose={() => setPanel(null)} />}
      {panel === "posting" && <PostingPanel projectId={projectId} owner={project.data?.role === "owner"} onClose={() => setPanel(null)} />}
      {panel === "render" && <RenderMonth key={month} projectId={projectId} from={`${month}-01`} to={lastDay(month)} onClose={() => setPanel(null)} />}
      {ask.data && <ApprovalCreated created={ask.data} />}
      {exported && (
        <p role="status" className="mb-4 text-[13px] text-muted">
          {exported.sent ? `Downloading ${exported.sent} ${exported.sent === 1 ? "post" : "posts"}, with captions and a CSV for scheduling tools.` : "No creation planned this month has a finished render yet."}
          {exported.left.length > 0 && ` Left out: ${exported.left.map((p) => `${p.title} (${p.state})`).join(", ")}.`}
        </p>
      )}
      {selected && <SelectedPost post={selected} projectId={projectId} entry={entries.find((e) => e.id === selected.id)} onMove={(date) => move.mutate({ post: selected, date })} onClose={() => setSelected(null)} />}
      {(move.error ?? calendar.error ?? exporting.error ?? ask.error) && <ErrorNote error={move.error ?? calendar.error ?? exporting.error ?? ask.error} />}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_260px]">
        <div className="overflow-x-auto rounded-lg border border-line bg-surface shadow-card">
          <div className="grid min-w-[760px] grid-cols-7">
            {days.slice(0, 7).map((d) => (
              <div key={d} className="border-b border-line px-2 py-1.5 text-xs font-medium text-muted">
                {dayLabel(d, { weekday: "short" })}
              </div>
            ))}
            {days.map((d, i) => (
              <div
                key={d}
                {...dropOn(d, d)}
                className={cx("min-h-28 space-y-1 border-line p-1.5", i % 7 !== 6 && "border-r", i < days.length - 7 && "border-b", over === d ? "bg-accent-soft" : !d.startsWith(month) && "bg-sunken/60")}
              >
                <p className={cx("text-xs", d === start ? "font-semibold text-accent-text" : d.startsWith(month) ? "text-muted" : "text-faint")}>
                  <time dateTime={d}>{Number(d.slice(8))}</time>
                  {d === start && " · Today"}
                </p>
                {dates.data?.occasions.filter((o) => o.date === d).map((o) => (
                  <p key={o.key} className="text-[11px] leading-tight text-accent-text">
                    {o.name}
                  </p>
                ))}
                {dates.data?.weeklyOffer && offerRuns(dates.data.weeklyOffer, d) && <p className="line-clamp-2 text-[11px] leading-tight text-muted">{dates.data.weeklyOffer.text}</p>}
                {entries.filter((e) => e.plannedFor === d).map((e) => chip(asPost(e), e))}
              </div>
            ))}
          </div>
        </div>
        <div {...dropOn("unplanned", null)}>
          <Card className={cx(over === "unplanned" && "border-accent")}>
            <CardHeader title="Not planned yet" description="Drag one onto a day, or select it and pick a date." />
            <div className="max-h-[36rem] space-y-1 overflow-y-auto p-3">
              {ideas.isPending || creations.isPending ? (
                <Spinner />
              ) : unplanned.length ? (
                unplanned.map((p) => chip(p))
              ) : (
                <p className="text-[13px] text-muted">
                  {ideas.data?.length || creations.data?.length ? "Nothing is waiting for a day. " : "Nothing to plan yet. "}
                  <Link href={`/p/${projectId}/ideas`} className="text-accent-text underline">
                    Get ideas
                  </Link>
                </p>
              )}
            </div>
          </Card>
        </div>
      </div>
      <ApprovalLinks projectId={projectId} />
    </>
  );
}

export default function CalendarPage() {
  const { projectId } = useParams<{ projectId: string }>();
  // The day and the first weekday are the user's own, which only the browser knows.
  const [local, setLocal] = useState<{ start: string; weekday: number } | null>(null);
  useEffect(() => setLocal({ start: today(), weekday: firstWeekday() }), []);
  return (
    <>
      <PageHeader title="Calendar" description="Plan what to post and when. Download each post on its day, or have Posting send it to a tool that posts for you." />
      {local ? <Calendar projectId={projectId} {...local} /> : <Spinner />}
    </>
  );
}

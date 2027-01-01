"use client";

import { MEDIA_FORMATS, type MediaFormat } from "@openpromo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, MessageSquare } from "lucide-react";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ApprovalBadge } from "@/components/approvals";
import { FormatFrame } from "@/components/media";
import { Button, Card, ErrorNote, Field, Input, Spinner, Textarea } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import type { ApprovalStatus } from "@/lib/hooks";
import { safeHref } from "@/lib/url";

type Post = {
  id: string;
  title: string;
  date: string | null;
  caption: string;
  version: string;
  status: ApprovalStatus;
  comment: string;
  reviewer: string;
  files: { url: string; kind: "image" | "video" | "audio" | "document"; format: MediaFormat; poster: string | null }[];
};
type Review = { title: string; project: string; agency: { name: string | null; website: string | null; logo: string | null }; logo: string | null; expiresAt: string; posts: Post[] };

const NAME_KEY = "openpromo-reviewer";

function PostCard({ post, token, name }: { post: Post; token: string; name: string }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [comment, setComment] = useState("");
  const reload = () => queryClient.invalidateQueries({ queryKey: ["review", token] });
  const answer = useMutation({
    mutationFn: (status: "approved" | "changes") => api(`/review/${token}/posts/${post.id}`, { method: "POST", body: { status, comment: status === "changes" ? comment : "", reviewer: name, version: post.version } }),
    onSuccess: () => {
      setAsking(false);
      setComment("");
      return reload();
    },
  });
  const formats = [...new Set(post.files.map((f) => f.format))];
  const [format, setFormat] = useState(formats[0]);
  const shown = post.files.filter((f) => f.format === (format && formats.includes(format) ? format : formats[0]) && f.kind !== "document");
  const outOfDate = answer.error instanceof ApiError && answer.error.code === "out_of_date";

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <h2 className="min-w-0 flex-1 font-display text-base font-semibold">{post.title}</h2>
        {post.date && <p className="text-[13px] text-muted">{new Date(`${post.date}T00:00:00Z`).toLocaleDateString(undefined, { dateStyle: "long", timeZone: "UTC" })}</p>}
        {post.files.length > 0 && <ApprovalBadge status={post.status} client />}
      </div>
      <div className="grid gap-4 p-4 sm:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        <div>
          {shown.length === 0 ? (
            <p className="rounded-md bg-sunken p-6 text-center text-[13px] text-muted">This post is being changed. Come back later to see the new version.</p>
          ) : (
            <div className="flex snap-x gap-2 overflow-x-auto">
              {shown.map((file, i) => (
                <FormatFrame key={file.url} format={file.format} className="w-full shrink-0 snap-center">
                  {file.kind === "video" ? (
                    <video src={file.url} poster={file.poster ?? undefined} controls playsInline preload="metadata" className="size-full object-contain" />
                  ) : (
                    <a href={file.url} target="_blank" rel="noreferrer">
                      <img src={file.url} alt={shown.length > 1 ? `Slide ${i + 1} of ${shown.length}` : post.title} className="size-full object-contain" />
                    </a>
                  )}
                </FormatFrame>
              ))}
            </div>
          )}
          {shown.length > 1 && <p className="mt-1 text-center text-xs text-muted">{shown.length} slides: scroll sideways</p>}
          {formats.length > 1 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {formats.map((f) => (
                <Button key={f} size="sm" variant={f === format ? "secondary" : "ghost"} onClick={() => setFormat(f)}>
                  {MEDIA_FORMATS[f].label}
                </Button>
              ))}
            </div>
          )}
        </div>
        <div className="space-y-4">
          {post.caption && <p className="text-[15px] whitespace-pre-line">{post.caption}</p>}
          {post.comment && (
            <p className="rounded-md bg-sunken px-3 py-2 text-[13px]">
              <span className="font-semibold">{post.reviewer}:</span> {post.comment}
            </p>
          )}
          {post.files.length > 0 &&
            (asking ? (
              <form
                className="space-y-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  answer.mutate("changes");
                }}
              >
                <Field label="What should change?">
                  <Textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={3} maxLength={2000} autoFocus required />
                </Field>
                <div className="flex gap-2">
                  <Button type="submit" variant="primary" loading={answer.isPending} disabled={!comment.trim() || !name.trim()}>
                    Send
                  </Button>
                  <Button variant="ghost" onClick={() => setAsking(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <div className="flex flex-wrap gap-2">
                {post.status !== "approved" && (
                  <Button variant="primary" loading={answer.isPending} disabled={!name.trim()} onClick={() => answer.mutate("approved")}>
                    <Check className="size-4" aria-hidden /> Approve
                  </Button>
                )}
                <Button disabled={!name.trim()} onClick={() => setAsking(true)}>
                  <MessageSquare className="size-4" aria-hidden /> Ask for changes
                </Button>
              </div>
            ))}
          {answer.error && <ErrorNote error={answer.error} />}
          {outOfDate && (
            <Button
              size="sm"
              onClick={() => {
                answer.reset();
                void reload();
              }}
            >
              Show the new version
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

/** Who made the posts, when an agency did. */
function AgencyHeader({ agency }: { agency: Review["agency"] }) {
  if (!agency.name && !agency.logo) return null;
  const link = safeHref(agency.website ?? "");
  const shown = (
    <>
      {agency.logo && <img src={agency.logo} alt={agency.name ? "" : "Agency logo"} className="h-9 max-w-40 rounded-md bg-white object-contain p-1" />}
      {agency.name && <span className="text-sm font-medium">{agency.name}</span>}
    </>
  );
  return (
    <div className="mb-6 border-b border-line pb-4">
      {link ? (
        <a href={link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-3 hover:text-accent-text">
          {shown}
        </a>
      ) : (
        <span className="inline-flex items-center gap-3">{shown}</span>
      )}
    </div>
  );
}

/** What a client sees: the posts to approve. No account, only the link. */
export default function ReviewPage() {
  const { token } = useParams<{ token: string }>();
  const review = useQuery({ queryKey: ["review", token], queryFn: () => api<Review>(`/review/${token}`), retry: false });
  const [name, setName] = useState("");
  useEffect(() => setName(localStorage.getItem(NAME_KEY) ?? ""), []);
  const data = review.data;
  useEffect(() => {
    if (data) document.title = [data.title, data.agency.name].filter(Boolean).join(" · ");
  }, [data]);
  const waiting = data?.posts.filter((p) => p.files.length && p.status === "waiting").length ?? 0;

  return (
    <main className="mx-auto max-w-4xl px-4 py-8">
      {review.isPending ? (
        <Spinner />
      ) : review.error ? (
        <ErrorNote error={review.error} />
      ) : (
        <>
          <AgencyHeader agency={data!.agency} />
          <header className="mb-6 flex flex-wrap items-center gap-4">
            {data!.logo && <img src={data!.logo} alt={data!.project} className="h-10 max-w-40 object-contain" />}
            <div className="min-w-0 flex-1">
              <h1 className="font-display text-xl font-semibold">{data!.title}</h1>
              <p className="text-[13px] text-muted" role="status">
                {waiting ? `${waiting} of ${data!.posts.length} waiting for your answer` : "You have answered everything here. Thank you."}
              </p>
            </div>
            <div className="w-full sm:w-56">
              <Field label="Your name">
                <Input
                  value={name}
                  maxLength={80}
                  autoComplete="name"
                  placeholder="Needed to answer"
                  onChange={(e) => {
                    setName(e.target.value);
                    localStorage.setItem(NAME_KEY, e.target.value);
                  }}
                />
              </Field>
            </div>
          </header>
          <div className="space-y-6">
            {data!.posts.map((post) => (
              <PostCard key={`${post.id}:${post.version}`} post={post} token={token} name={name} />
            ))}
          </div>
        </>
      )}
    </main>
  );
}

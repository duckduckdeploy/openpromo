"use client";

import { LANGUAGES } from "@openpromo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Clapperboard, ExternalLink, Image as ImageIcon, Images, RefreshCw, Search, Star } from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, Card, CardHeader, cx, EmptyState, ErrorNote, Field, Input, PageHeader, Select, Spinner } from "@/components/ui";
import { api, dateTime } from "@/lib/api";
import { type Creation, type Place, type Project, type Review, type Reviews, useProject, useReviews } from "@/lib/hooks";
import { safeHref } from "@/lib/url";

const MAX = 5;

const Stars = ({ rating }: { rating: number }) => (
  <span className="inline-flex items-center gap-0.5 text-warn" role="img" aria-label={`${rating} of 5 stars`}>
    {Array.from({ length: 5 }, (_, i) => (
      <Star key={i} className={cx("size-3.5", i < rating ? "fill-current" : "opacity-30")} aria-hidden />
    ))}
  </span>
);

/** Two paid steps, each with its price: find the business, then read its reviews. */
function FindBusiness({ projectId, name, language, onRead }: { projectId: string; name: string; language: string; onRead: (data: Reviews) => void }) {
  const [query, setQuery] = useState(name);
  const find = useMutation({ mutationFn: () => api<Place[]>(`/projects/${projectId}/reviews/find`, { method: "POST", body: { query: query.trim() || undefined } }) });
  const queryClient = useQueryClient();
  const setLanguage = useMutation({ mutationFn: (next: string) => api<Project>(`/projects/${projectId}`, { method: "PATCH", body: { language: next } }), onSuccess: (updated) => queryClient.setQueryData(["project", projectId], updated) });
  const read = useMutation({ mutationFn: (placeId: string) => api<Reviews>(`/projects/${projectId}/reviews/refresh`, { method: "POST", body: { placeId } }), onSuccess: onRead });
  return (
    <Card className="mb-6">
      <CardHeader title="Find the business on Google" description="Looking it up costs about $0.07, and reading its reviews about $0.02." />
      <form
        className="flex flex-wrap items-end gap-2 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          find.mutate();
        }}
      >
        <div className="min-w-60 flex-1">
          <Field label="Name and town">
            <Input value={query} maxLength={200} onChange={(e) => setQuery(e.target.value)} placeholder="Crumb & Co, Austin" />
          </Field>
        </div>
        <div className="w-44">
          <Field label="Reviews written in">
            <Select value={language} disabled={setLanguage.isPending} onChange={(e) => setLanguage.mutate(e.target.value)}>
              {Object.entries(LANGUAGES).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Button type="submit" variant="primary" disabled={setLanguage.isPending} loading={find.isPending}>
          <Search className="size-4" aria-hidden /> Find for $0.07
        </Button>
      </form>
      {find.data && (
        <ul className="divide-y divide-line border-t border-line">
          {find.data.length === 0 && <li className="p-4 text-[13px] text-muted">Nothing found. Add the town or street.</li>}
          {find.data.map((place) => (
            <li key={place.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {place.name} {place.sameWebsite && <Badge tone="pos">Same website</Badge>}
                </p>
                <p className="text-muted">{[place.address, place.rating ? `${place.rating} stars from ${place.reviews} reviews` : "No reviews"].filter(Boolean).join(" · ")}</p>
              </div>
              <Button size="sm" loading={read.isPending && read.variables === place.id} disabled={read.isPending || !place.reviews} onClick={() => read.mutate(place.id)}>
                Read reviews for $0.02
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ErrorNote error={find.error ?? read.error ?? setLanguage.error} />
    </Card>
  );
}

function ReviewRow({ review, chosen, disabled, onToggle }: { review: Review; chosen: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <li>
      <label className={cx("flex gap-3 px-4 py-3", disabled ? "opacity-60" : "cursor-pointer hover:bg-sunken", chosen && "bg-sunken")}>
        <input type="checkbox" className="mt-1" checked={chosen} disabled={disabled} onChange={onToggle} />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="font-medium">{review.author}</span> <Stars rating={review.rating} />
            <span className="text-muted">{review.reviewedAt && dateTime(review.reviewedAt)}</span>
            {safeHref(review.url ?? "") && (
              <a href={safeHref(review.url ?? "")} target="_blank" rel="noreferrer" className="text-muted hover:text-ink" aria-label={`${review.author}'s review on Google`}>
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            )}
          </p>
          <p className="text-sm">{review.text}</p>
          {review.quote !== review.text && <p className="text-[13px] text-muted">On screen: “{review.quote}”</p>}
        </div>
      </label>
    </li>
  );
}

export default function ReviewsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const project = useProject(projectId);
  const reviews = useReviews(projectId);
  const [chosen, setChosen] = useState<string[]>([]);
  const [finding, setFinding] = useState(false);

  const saved = (data: Reviews) => {
    queryClient.setQueryData(["reviews", projectId], data);
    setChosen([]);
    setFinding(false);
  };
  const refresh = useMutation({ mutationFn: () => api<Reviews>(`/projects/${projectId}/reviews/refresh`, { method: "POST", body: {} }), onSuccess: saved });
  const make = useMutation({
    mutationFn: (type: "image" | "carousel" | "reel") => api<Creation>(`/projects/${projectId}/reviews/post`, { method: "POST", body: { type, reviews: chosen.map((id) => ({ id })) } }),
    onSuccess: (creation) => {
      void queryClient.invalidateQueries({ queryKey: ["creations", projectId] });
      router.push(`/p/${projectId}/c/${creation.id}`);
    },
  });

  if (reviews.isPending || project.isPending) return <Spinner />;
  if (reviews.error || project.error) return <ErrorNote error={reviews.error ?? project.error} />;
  const { place, reviews: rows } = reviews.data;

  return (
    <>
      <PageHeader
        title="Reviews"
        description={place ? [place.name, place.rating && `${place.rating} stars`, place.total && `${place.total} reviews on Google`, `read ${dateTime(place.readAt)}`].filter(Boolean).join(" · ") : "Turn what customers wrote on Google into posts, word for word."}
        action={
          place && (
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => setFinding(!finding)}>
                Another business
              </Button>
              <Button loading={refresh.isPending} onClick={() => refresh.mutate()}>
                <RefreshCw className="size-4" aria-hidden /> Read again for $0.02
              </Button>
            </div>
          )
        }
      />
      <ErrorNote error={refresh.error} />
      {(!place || finding) && <FindBusiness projectId={projectId} name={project.data.brand?.identity.name ?? project.data.name} language={project.data.language} onRead={saved} />}
      {place && rows.length === 0 && <EmptyState title="Nothing to quote yet">Only reviews of 4 and 5 stars with some words are kept, and there are none.</EmptyState>}
      {rows.length > 0 && (
        <Card>
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
            <p className="min-w-52 flex-1 text-[13px] text-muted" role="status">
              {chosen.length ? `${chosen.length} chosen, in this order.` : `Choose up to ${MAX} reviews.`} Making the post is free.
            </p>
            <Button size="sm" disabled={chosen.length !== 1 || make.isPending} loading={make.isPending && make.variables === "image"} onClick={() => make.mutate("image")} title="One review">
              <ImageIcon className="size-4" aria-hidden /> Image
            </Button>
            <Button size="sm" disabled={!chosen.length || make.isPending} loading={make.isPending && make.variables === "carousel"} onClick={() => make.mutate("carousel")}>
              <Images className="size-4" aria-hidden /> Carousel
            </Button>
            <Button size="sm" disabled={!chosen.length || make.isPending} loading={make.isPending && make.variables === "reel"} onClick={() => make.mutate("reel")}>
              <Clapperboard className="size-4" aria-hidden /> Reel
            </Button>
          </div>
          <ErrorNote error={make.error} />
          <ul className="divide-y divide-line">
            {rows.map((review) => (
              <ReviewRow
                key={review.id}
                review={review}
                chosen={chosen.includes(review.id)}
                disabled={!chosen.includes(review.id) && chosen.length >= MAX}
                onToggle={() => setChosen(chosen.includes(review.id) ? chosen.filter((id) => id !== review.id) : [...chosen, review.id])}
              />
            ))}
          </ul>
          <p className="border-t border-line px-4 py-3 text-[13px] text-muted">Only the first name and an initial are kept. For an advert, ask the customer first.</p>
        </Card>
      )}
    </>
  );
}

"use client";

import { COUNTRIES, type Country, type Occasion, type WeeklyOffer } from "@openpromo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Lightbulb } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Idea, LocalDates as Dates } from "@/lib/hooks";
import { Button, Card, CardHeader, ErrorNote, Field, Input, Select } from "./ui";

const label = (day: string, options: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
/** 2027-02-01 was a Monday. */
const weekdayName = (weekday: number) => label(`2027-02-0${weekday}`, { weekday: "long" });

const countryName = (() => {
  const names = new Intl.DisplayNames(undefined, { type: "region" });
  return (country: Country) => names.of(country) ?? country;
})();
/** A first guess from the browser. Nothing is used until it is saved. */
const likelyCountry = () => COUNTRIES.find((c) => c === new Intl.Locale(navigator.language).region) ?? "";

/** The country whose dates are used, the offer that repeats, and the month's dates with an idea for each. */
export function LocalDates({ projectId, dates, today, onClose }: { projectId: string; dates: Dates; today: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [country, setCountry] = useState<Country | "">(dates.country ?? likelyCountry());
  const [weekday, setWeekday] = useState(dates.weeklyOffer?.weekday ?? 2);
  const [text, setText] = useState(dates.weeklyOffer?.text ?? "");
  const [until, setUntil] = useState(dates.weeklyOffer?.until ?? "");
  const save = useMutation({
    mutationFn: () => {
      const weeklyOffer: WeeklyOffer | null = text.trim() ? { weekday, text: text.trim(), until: until || null } : null;
      return api(`/projects/${projectId}`, { method: "PATCH", body: { country: country || null, weeklyOffer } });
    },
    onSuccess: async () => {
      for (const key of ["project", "plan-estimate"]) void queryClient.invalidateQueries({ queryKey: [key, projectId] });
      await queryClient.invalidateQueries({ queryKey: ["dates", projectId] });
    },
  });
  const write = useMutation({
    mutationFn: (occasion: Occasion) => api<Idea[]>(`/projects/${projectId}/ideas`, { method: "POST", body: { count: 1, occasion: occasion.key, plannedFor: occasion.date } }),
    onSuccess: () => {
      for (const key of ["ideas", "calendar"]) void queryClient.invalidateQueries({ queryKey: [key, projectId] });
    },
  });
  const coming = dates.occasions.filter((o) => o.date >= today);
  return (
    <Card className="mb-4">
      <CardHeader title="Local dates and weekly offer" description="Make a month plans posts around these. Feasts that follow the moon, such as Ramadan or Diwali, are not listed: name them in the notes." />
      <form
        className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-[180px_150px_minmax(0,1fr)_170px_auto] xl:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Your customers are in">
          <Select value={country} onChange={(e) => setCountry(e.target.value as Country | "")}>
            <option value="">No dates</option>
            {COUNTRIES.map((c) => (
              <option key={c} value={c}>
                {countryName(c)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Offer every">
          <Select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6, 7].map((d) => (
              <option key={d} value={d}>
                {weekdayName(d)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Weekly offer (optional)">
          <Input value={text} maxLength={160} onChange={(e) => setText(e.target.value)} placeholder="e.g. 2 croissants for $5" />
        </Field>
        <Field label="Last day (optional)">
          <Input type="date" value={until} min={today} onChange={(e) => setUntil(e.target.value)} />
        </Field>
        <div className="flex gap-2">
          <Button type="submit" variant="primary" loading={save.isPending}>
            Save
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      </form>
      {save.isSuccess && (
        <p role="status" className="px-4 pb-3 text-[13px] text-muted">
          Saved.
        </p>
      )}
      {coming.length > 0 && (
        <ul className="divide-y divide-line border-t border-line">
          {coming.map((o) => (
            <li key={`${o.key}${o.date}`} className="flex items-center gap-3 px-4 py-2 text-[13px]">
              <span className="w-28 text-muted">{label(o.date, { weekday: "short", month: "short", day: "numeric" })}</span>
              <span className="flex-1 font-medium">{o.name}</span>
              <Button size="sm" disabled={write.isPending} loading={write.isPending && write.variables === o} onClick={() => write.mutate(o)} title="One writing call, about $0.02 to $0.06">
                <Lightbulb className="size-4" aria-hidden /> Write an idea (about $0.04)
              </Button>
            </li>
          ))}
        </ul>
      )}
      {write.data && (
        <p role="status" className="px-4 py-3 text-[13px] text-muted">
          “{write.data[0]?.title}” is on the calendar. Drag it earlier if people need time to order.
        </p>
      )}
      <ErrorNote error={save.error ?? write.error} />
    </Card>
  );
}

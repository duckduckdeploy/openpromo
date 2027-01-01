"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Me } from "@/lib/auth";
import { Button, Card, CardHeader, ErrorNote, Field, Input } from "./ui";

const readFile = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("The file could not be read."));
    reader.readAsDataURL(file);
  });

/** Whose name and logo clients see on approval pages. */
export function AgencyCard({ settings }: { settings: Me["settings"] }) {
  const queryClient = useQueryClient();
  const { agency } = settings;
  const [name, setName] = useState(agency.name ?? "");
  const [website, setWebsite] = useState(agency.website ?? "");
  const input = useRef<HTMLInputElement>(null);
  const save = useMutation({
    mutationFn: (body: { name?: string | null; website?: string | null; logo?: string | null }) => api("/settings/agency", { method: "PUT", body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["me"] }),
  });
  const upload = useMutation({ mutationFn: async (file: File) => save.mutateAsync({ logo: await readFile(file) }) });
  return (
    <Card>
      <CardHeader title="Your agency" description="Shown to clients at the top of approval pages. Leave it empty if you do not work for clients." />
      <div className="space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          {agency.logo && <img src={agency.logo} alt="Your logo" className="h-12 max-w-48 rounded-md bg-white object-contain p-1.5" />}
          <Button size="sm" loading={upload.isPending} onClick={() => input.current?.click()}>
            <Upload className="size-4" aria-hidden /> {agency.logo ? "Change logo" : "Upload a logo"}
          </Button>
          {agency.logo && (
            <Button size="sm" variant="ghost" onClick={() => save.mutate({ logo: null })}>
              Remove
            </Button>
          )}
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) upload.mutate(file);
              e.target.value = "";
            }}
          />
        </div>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ name: name.trim() || null, website: website.trim() || null });
          }}
        >
          <div className="w-60">
            <Field label="Name">
              <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Studio North" />
            </Field>
          </div>
          <div className="w-72">
            <Field label="Website">
              <Input value={website} maxLength={300} onChange={(e) => setWebsite(e.target.value)} placeholder="studionorth.com" />
            </Field>
          </div>
          <Button type="submit" loading={save.isPending && !upload.isPending}>
            Save
          </Button>
          {save.isSuccess && <span className="pb-2 text-[13px] text-pos">Saved</span>}
        </form>
        <ErrorNote error={upload.error ?? save.error} />
      </div>
    </Card>
  );
}

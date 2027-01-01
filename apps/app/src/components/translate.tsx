"use client";

import { type Language, LANGUAGES } from "@openpromo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Languages } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Creation } from "@/lib/hooks";
import { Button, Card, CardHeader, ErrorNote, Select } from "./ui";

type Translated = Creation & { notes: string[] };

/** Makes a copy in another language, which is then checked and rendered like any other creation. */
export function Translate({ projectId, creationId, video, disabled, beforeSend }: { projectId: string; creationId: string; video: boolean; disabled: boolean; beforeSend: () => Promise<void> }) {
  const queryClient = useQueryClient();
  const [language, setLanguage] = useState<Language>("es");
  const [made, setMade] = useState<Translated[]>([]);
  const translate = useMutation({
    mutationFn: async () => {
      await beforeSend();
      return api<Translated>(`/creations/${creationId}/translate`, { method: "POST", body: { language } });
    },
    onSuccess: (creation) => {
      setMade((before) => [...before, creation]);
      void queryClient.invalidateQueries({ queryKey: ["creations", projectId] });
    },
  });
  return (
    <Card>
      <CardHeader title="Another language" description={`Makes a translated copy for about $0.05. Its pictures${video ? ", clips and music are reused; rendering pays for a new voiceover" : " are reused"}.`} />
      <div className="space-y-3 px-4 py-4">
        <div className="flex gap-2">
          <Select value={language} onChange={(e) => setLanguage(e.target.value as Language)} aria-label="Language">
            {Object.entries(LANGUAGES).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </Select>
          <Button loading={translate.isPending} disabled={disabled} onClick={() => translate.mutate()}>
            <Languages className="size-4" aria-hidden /> Translate
          </Button>
        </div>
        {made.map((creation) => (
          <div key={creation.id} className="text-[13px]" role="status">
            <Link href={`/p/${projectId}/c/${creation.id}`} className="text-accent-text underline underline-offset-2">
              {creation.title}
            </Link>
            {creation.notes.map((note) => (
              <p key={note} className="text-muted">
                {note}
              </p>
            ))}
          </div>
        ))}
        <ErrorNote error={translate.error} />
      </div>
    </Card>
  );
}

"use client";

import { type CreationType, estimateSpecUsd, creationSpec, type MediaRef, spokenSeconds } from "@openpromo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, usd } from "@/lib/api";
import type { Creation } from "@/lib/hooks";
import { MediaPicker } from "./media-picker";
import { Button, Card, CardHeader, ErrorNote, Field, Select, Textarea } from "./ui";

const VOICES = { sarah: "Sarah, American woman", alice: "Alice, British woman", bella: "Bella, American woman", george: "George, British man", brian: "Brian, American man", chris: "Chris, American man", charlie: "Charlie, Australian man" };

/** What rendering it will cost, as the server works it out. */
const priceOf = (script: string) => estimateSpecUsd(creationSpec.parse({ scenes: [{ id: "s1", layout: "full", text: {}, dialogue: script, media: { generate: { kind: "video", prompt: "", speaks: true } } }] }));

/** One photo and a script become a person speaking to camera. */
export function NewPresenter({ projectId, type, onClose }: { projectId: string; type: CreationType; onClose: () => void }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [photo, setPhoto] = useState<MediaRef | null>(null);
  const [script, setScript] = useState("");
  const [voice, setVoice] = useState("sarah");
  const [consent, setConsent] = useState(false);
  const words = script.trim();
  const create = useMutation({
    mutationFn: () => api<Creation>(`/projects/${projectId}/presenter`, { method: "POST", body: { assetId: photo?.assetId, script: words, type, voice, consent } }),
    onSuccess: (creation) => {
      void queryClient.invalidateQueries({ queryKey: ["creations", projectId] });
      router.push(`/p/${projectId}/c/${creation.id}`);
    },
  });
  return (
    <Card className="mb-6">
      <CardHeader title="Talking presenter" description="A photo of a person says your words to camera, lips in sync, with captions and your call to action at the end." />
      <form
        className="space-y-4 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <MediaPicker
          projectId={projectId}
          label="Photo: one person, facing the camera"
          value={photo}
          libraryOnly
          onChange={(ref) => {
            // Agreeing is about one person, so another photo asks again.
            if (ref?.assetId !== photo?.assetId) setConsent(false);
            setPhoto(ref);
          }}
        />
        <Field label="What they say" hint={`${script.length} of 600 characters`}>
          <Textarea value={script} maxLength={600} rows={4} onChange={(e) => setScript(e.target.value)} placeholder="e.g. Hi, I'm Ana. We bake every loaf before six in the morning, so it is still warm when you walk in." />
        </Field>
        <div className="w-60">
          <Field label="Voice">
            <Select value={voice} onChange={(e) => setVoice(e.target.value)}>
              {Object.entries(VOICES).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <label className="flex items-start gap-2 text-[13px]">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 accent-[var(--color-accent)]" />
          <span>
            The person in this photo agreed to appear and speak in this video, or is not a real person.
            <span className="block text-muted">Most networks ask you to mark videos like this as made with AI when you post them.</span>
          </span>
        </label>
        {words.length >= 10 && (
          <p role="status" className="text-[13px] text-muted">
            About {Math.round(spokenSeconds(words))} seconds. Rendering it costs about {usd(priceOf(words))}, or about a cent as a draft, where the photo stays still. Setting it up is free.
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" loading={create.isPending} disabled={!photo?.assetId || words.length < 10 || !consent}>
            <UserRound className="size-4" aria-hidden /> Set it up
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
        <ErrorNote error={create.error} />
      </form>
    </Card>
  );
}

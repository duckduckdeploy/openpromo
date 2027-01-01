"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut, Trash2, UserPlus } from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { ShareLink } from "@/components/approvals";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge, Button, Card, CardHeader, ErrorNote, Field, Input, PageHeader, Select, Spinner } from "@/components/ui";
import { api, dateOnly } from "@/lib/api";
import { type Role, useMe, useProject } from "@/lib/hooks";

type Person = { userId: string; name: string; email: string; role: Role };
type Invite = { id: string; role: Role; email: string | null; expiresAt: string; url: string };
type Team = { people: Person[]; invites: Invite[] };

const ROLES = { editor: "Editor", viewer: "Viewer" } as const;
type Invited = keyof typeof ROLES;

const RoleSelect = ({ value, onChange, label, disabled }: { value: Invited; onChange: (role: Invited) => void; label: string; disabled?: boolean }) => (
  <Select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as Invited)} aria-label={label}>
    {Object.entries(ROLES).map(([key, name]) => (
      <option key={key} value={key}>
        {name}
      </option>
    ))}
  </Select>
);

export default function TeamPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useMe();
  const project = useProject(projectId);
  const team = useQuery({ queryKey: ["team", projectId], queryFn: () => api<Team>(`/projects/${projectId}/members`) });
  const [role, setRole] = useState<Invited>("editor");
  const [email, setEmail] = useState("");
  const [removing, setRemoving] = useState<Person | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["team", projectId] });

  const invite = useMutation({
    mutationFn: () => api<Invite & { emailed: boolean }>(`/projects/${projectId}/invites`, { method: "POST", body: { role, email: email.trim() || undefined } }),
    onSuccess: () => {
      setEmail("");
      return refresh();
    },
  });
  const withdraw = useMutation({ mutationFn: (id: string) => api(`/projects/${projectId}/invites/${id}`, { method: "DELETE" }), onSuccess: refresh });
  const change = useMutation({ mutationFn: (to: { userId: string; role: Invited }) => api(`/projects/${projectId}/members/${to.userId}`, { method: "PATCH", body: { role: to.role } }), onSuccess: refresh });
  const remove = useMutation({
    mutationFn: (person: Person) => api(`/projects/${projectId}/members/${person.userId}`, { method: "DELETE" }),
    onSuccess: (_, person) => {
      setRemoving(null);
      if (person.userId !== me.data?.user.id) return refresh();
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      router.push("/projects");
    },
  });

  if (team.isPending || project.isPending || !me.data) return <Spinner />;
  if (team.error || project.error) return <ErrorNote error={team.error ?? project.error} />;
  const owner = project.data.role === "owner";
  const myself = me.data.user.id;

  return (
    <>
      <PageHeader title="Team" description="Editors can change everything and make posts. Viewers can look and download." />
      <div className="space-y-6">
        {owner && (
          <Card>
            <CardHeader title="Invite someone" description="Anything an editor makes is paid from your HybridAPI balance. To cap it, set a limit for this project in Settings." />
            <form
              className="flex flex-wrap items-end gap-2 p-4"
              onSubmit={(e) => {
                e.preventDefault();
                invite.mutate();
              }}
            >
              <div className="min-w-60 flex-1">
                <Field label="Email (optional)">
                  <Input type="email" value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} placeholder="sam@studionorth.com" />
                </Field>
              </div>
              <div className="w-36">
                <RoleSelect value={role} onChange={setRole} label="Role" />
              </div>
              <Button type="submit" variant="primary" loading={invite.isPending}>
                <UserPlus className="size-4" aria-hidden /> Make invitation
              </Button>
            </form>
            {invite.data && (
              <p className="px-4 pb-4 text-[13px]" role="status">
                {invite.data.emailed ? `Sent to ${invite.data.email}. The link is below too.` : "Send the link below to them. Whoever opens it first and signs in joins the project."}
              </p>
            )}
            <ErrorNote error={invite.error} />
          </Card>
        )}
        {team.data.invites.length > 0 && (
          <Card>
            <CardHeader title="Open invitations" description="Each link works once." />
            <ul className="divide-y divide-line">
              {team.data.invites.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
                  <p className="w-56">
                    <span className="font-medium">{i.email ?? "Anyone with the link"}</span>
                    <span className="block text-muted">
                      {ROLES[i.role as Invited]}, until {dateOnly(i.expiresAt)}
                    </span>
                  </p>
                  <ShareLink url={i.url} label="Invitation link" />
                  <Button size="sm" variant="ghost" loading={withdraw.isPending && withdraw.variables === i.id} onClick={() => withdraw.mutate(i.id)}>
                    Withdraw
                  </Button>
                </li>
              ))}
            </ul>
            <ErrorNote error={withdraw.error} />
          </Card>
        )}
        <Card>
          <CardHeader title="People" />
          <ul className="divide-y divide-line">
            {team.data.people.map((person) => (
              <li key={person.userId} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
                <p className="min-w-52 flex-1">
                  <span className="font-medium">
                    {person.name} {person.userId === myself && <span className="text-muted">(you)</span>}
                  </span>
                  <span className="block text-muted">{person.email}</span>
                </p>
                {owner && person.role !== "owner" ? (
                  <div className="w-32">
                    <RoleSelect value={person.role} disabled={change.isPending} onChange={(next) => change.mutate({ userId: person.userId, role: next })} label={`Role of ${person.name}`} />
                  </div>
                ) : (
                  <Badge tone={person.role === "owner" ? "accent" : "neutral"}>{person.role}</Badge>
                )}
                {person.role !== "owner" && (owner || person.userId === myself) && (
                  <Button size="sm" variant="ghost" onClick={() => setRemoving(person)}>
                    {owner ? <Trash2 className="size-4" aria-hidden /> : <LogOut className="size-4" aria-hidden />} {owner ? "Remove" : "Leave"}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <ErrorNote error={change.error} />
        </Card>
      </div>
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => removing && remove.mutate(removing)}
        title={owner ? `Remove ${removing?.name}?` : "Leave this project?"}
        confirmLabel={owner ? "Remove" : "Leave"}
        danger
        pending={remove.isPending}
        error={remove.error}
      >
        <p>{owner ? "They lose access at once. What they made stays." : "You lose access at once. To come back you need a new invitation."}</p>
      </ConfirmDialog>
    </>
  );
}

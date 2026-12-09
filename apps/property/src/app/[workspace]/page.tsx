import { listTeam } from '@rental/platform';
import { Card, CardHeader, PageTitle } from '@rental/ui';
import { getTenantContext } from '@/server/context';
import { db } from '@/server/db';

export async function generateMetadata({ params }: { params: Promise<{ workspace: string }> }) {
  return { title: (await params).workspace };
}

/** The workspace home. The property screens (portfolio, leases, rent, maintenance) arrive with S2-06. */
export default async function WorkspaceHome({ params }: { params: Promise<{ workspace: string }> }) {
  const ctx = await getTenantContext((await params).workspace);
  const team = await listTeam(db, ctx.tenant.id);
  return (
    <main id="main" className="mx-auto grid max-w-3xl gap-6 p-6">
      <PageTitle eyebrow="Rent Hatch Property" title={<span data-testid="workspace-name">{ctx.tenant.name}</span>} sub={`You are ${ctx.role === 'owner' ? 'the owner' : `a ${ctx.role}`}${ctx.readOnly ? ' (read-only)' : ''}.`} />
      <Card className="p-4">
        <CardHeader title="Team" />
        <ul className="mt-2 grid gap-1 text-sm">
          {team.members.map((m) => <li key={m.id}>{m.name} · {m.email} · {m.role}</li>)}
        </ul>
      </Card>
    </main>
  );
}

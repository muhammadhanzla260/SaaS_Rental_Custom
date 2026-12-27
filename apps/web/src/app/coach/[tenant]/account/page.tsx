import { ROLE_LABELS } from '@rental/core';
import { Avatar, Card } from '@rental/ui';
import { getTenantContext, portalPerson } from '@/server/context';
import { AccountActions } from './account-actions';

export const metadata = { title: 'Account' };

export default async function CoachAccountPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await getTenantContext(slug);
  const me = portalPerson(ctx);
  if (!me) return null;
  const rows: [string, string | null | undefined][] = [
    ['Email', me.email],
    ['Company', ctx.tenant.name],
    ['Role', ROLE_LABELS[me.role].label],
    ['Vehicle', me.vehicle],
    ['Title', me.title],
  ];
  return (
    <div className="flex flex-col gap-4">
      <Card className="flex items-center gap-4 p-4">
        <Avatar name={me.name} src={me.image} size={56} />
        <div className="min-w-0">
          <h1 className="truncate font-display text-xl font-bold text-fg">{me.name}</h1>
          <p className="truncate text-[13px] text-fg-2">{me.email}</p>
        </div>
      </Card>
      <Card className="divide-y divide-subtle">
        {rows.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3 px-4 py-3 text-sm"><span className="text-fg-3">{k}</span><span className="text-end font-medium text-fg">{v}</span></div>
        ))}
      </Card>
      <p className="px-1 text-[12px] text-fg-3">Your name, vehicle and title are set by your manager in Team settings.</p>
      {/* Signing out, password and phones belong to the coach, not to a support session. */}
      {!ctx.impersonation && <AccountActions />}
    </div>
  );
}

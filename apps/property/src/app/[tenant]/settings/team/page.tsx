import { listTeam } from '@rental/platform';
import { canProperty } from '@rental/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { Page } from '../../ui';
import { TeamSettings } from './team-settings';

export const metadata = { title: 'Team' };

/** Staff of this workspace: owners and admins invite people and set their role; each person has one login. */
export default async function PropertyTeamPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'settings.manage');
  const team = await listTeam(db, ctx.tenant.id);
  const readOnly = !!ctx.impersonation || !!ctx.suspended || !canProperty(ctx.role, 'settings.manage', ctx.membership?.permissions ?? []);
  return (
    <Page>
      <TeamSettings
        slug={slug}
        me={{ userId: ctx.user.id, role: ctx.role }}
        readOnly={readOnly}
        members={team.members.map((m) => ({ id: m.id, userId: m.userId, name: m.name, email: m.email, image: m.image, role: m.role, status: m.status as 'active' | 'disabled' }))}
        invites={team.invites.map((i) => ({ id: i.id, name: i.name, email: i.email, role: i.role, expiresAt: i.expiresAt.toISOString() }))}
      />
    </Page>
  );
}

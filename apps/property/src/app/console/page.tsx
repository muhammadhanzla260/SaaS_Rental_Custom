import { listConsoleOrgs } from '@rental/platform';
import { setupProgress } from '@rental/property/server';
import { requirePlatformAdmin } from '@/server/context';
import { db } from '@/server/db';
import { PropertyOrgsConsole } from './orgs-console';

export const metadata = { title: 'Organizations' };

/** Setup progress costs one small query per workspace: worked out for the 200 newest open ones, 8 at a time. */
const SETUP_LIMIT = 200;
const SETUP_PARALLEL = 8;

async function setupCounts(ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let i = 0; i < ids.length; i += SETUP_PARALLEL) {
    await Promise.all(ids.slice(i, i + SETUP_PARALLEL).map(async (id) => {
      const p = await setupProgress(db, id).catch(() => null);
      if (p) out.set(id, Object.values(p).filter(Boolean).length);
    }));
  }
  return out;
}

/** Every property management workspace in the property database: support sessions, edit, suspend, close, and a way into its logs. */
export default async function ConsolePage() {
  const { user } = await requirePlatformAdmin();
  const orgs = await listConsoleOrgs(db, user.id);
  const open = orgs.filter((o) => o.status !== 'closed').sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, SETUP_LIMIT);
  const setup = await setupCounts(open.map((o) => o.id));
  const eventsConsole = `${(process.env.EVENTS_APP_URL || 'https://app.renthatch.org').replace(/\/+$/, '')}/console`;
  return (
    <PropertyOrgsConsole
      eventsConsole={eventsConsole}
      orgs={orgs.map((o) => ({
        id: o.id, slug: o.slug, name: o.name, status: o.status, plan: o.plan, createdAt: o.createdAt.toISOString(), brandColor: o.brandColor,
        timezone: o.timezone, country: o.country, closedAt: o.closedAt?.toISOString() ?? null, ownerName: o.ownerName, ownerEmail: o.ownerEmail,
        ownerPending: o.ownerPending, users: o.users, setup: setup.get(o.id) ?? null,
      }))}
    />
  );
}

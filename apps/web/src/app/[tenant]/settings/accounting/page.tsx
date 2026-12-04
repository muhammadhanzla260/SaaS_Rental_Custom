import { getAccountingConnection, recentSyncLog } from '@rental/db';
import { quickbooksConfigured } from '@rental/payments';
import { pageContext } from '@/server/guards';
import { db } from '@/server/db';
import { AccountingSettingsView } from './accounting-settings';

export const metadata = { title: 'Accounting' };

const RESULT: Record<string, { kind: 'success' | 'warning' | 'danger'; text: string }> = {
  connected: { kind: 'success', text: 'QuickBooks is connected. Choose your accounts below, then switch sending on.' },
  cancelled: { kind: 'warning', text: 'You cancelled on the QuickBooks page. Nothing changed.' },
  expired: { kind: 'warning', text: 'That QuickBooks link expired or was already used. Press Connect QuickBooks again.' },
  failed: { kind: 'danger', text: 'QuickBooks could not be connected. Try again in a minute.' },
};

export default async function AccountingPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ qbo?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'settings.manage');
  const [conn, log] = await Promise.all([getAccountingConnection(db, ctx.tenant.id), recentSyncLog(db, ctx.tenant.id, 40)]);
  return (
    <AccountingSettingsView
      slug={slug}
      configured={quickbooksConfigured()}
      readOnly={ctx.readOnly}
      result={RESULT[sp.qbo ?? ''] ?? null}
      connection={conn ? {
        companyName: conn.companyName, environment: conn.environment, status: conn.status, settings: conn.settings,
        lastSyncAt: conn.lastSyncAt?.toISOString() ?? null, lastError: conn.lastError,
      } : null}
      log={log.map((l) => ({ id: l.id, at: l.createdAt.toISOString(), entity: l.entity, label: l.label, action: l.action, ok: l.ok, message: l.message }))}
    />
  );
}

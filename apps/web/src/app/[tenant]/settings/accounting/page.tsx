import { accountingHealth, getAccountingConnection, recentSyncLog } from '@rental/db';
import { quickbooksConfigured } from '@rental/payments';
import { pageContext } from '@/server/guards';
import { db } from '@/server/db';
import { AccountingSettingsView } from './accounting-settings';

export const metadata = { title: 'Accounting' };
// "Sync now" and "Send past records" send to QuickBooks inside the request.
export const maxDuration = 60;

const RESULT: Record<string, { kind: 'success' | 'warning' | 'danger'; text: string }> = {
  connected: { kind: 'success', text: 'QuickBooks is connected. Rent Hatch is setting it up and sending from today: nothing else to do.' },
  cancelled: { kind: 'warning', text: 'You cancelled on the QuickBooks page. Nothing changed.' },
  expired: { kind: 'warning', text: 'That QuickBooks link expired or was already used. Press Connect QuickBooks again.' },
  failed: { kind: 'danger', text: 'QuickBooks could not be connected. Try again in a minute; if it keeps failing, contact support.' },
};

export default async function AccountingPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ qbo?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'settings.manage');
  const [conn, log, health] = await Promise.all([getAccountingConnection(db, ctx.tenant.id), recentSyncLog(db, ctx.tenant.id, 40), accountingHealth(db, ctx.tenant.id)]);
  const s = conn?.settings;
  return (
    <AccountingSettingsView
      slug={slug}
      configured={quickbooksConfigured()}
      readOnly={ctx.readOnly}
      result={RESULT[sp.qbo ?? ''] ?? null}
      connection={conn && s ? {
        companyName: conn.companyName, environment: conn.environment, status: conn.status, lastSyncAt: conn.lastSyncAt?.toISOString() ?? null, lastError: conn.lastError,
        settings: {
          incomeAccountId: s.incomeAccountId, feeAccountId: s.feeAccountId, waiverAccountId: s.waiverAccountId, discountAccountId: s.discountAccountId,
          depositAccountId: s.depositAccountId, refundAccountId: s.refundAccountId, taxAccountId: s.taxAccountId, giftCardAccountId: s.giftCardAccountId,
          tipsAccountId: s.tipsAccountId, cardFeeAccountId: s.cardFeeAccountId, syncFrom: s.syncFrom, enabled: s.enabled,
        },
        setupAt: s.setup?.at ?? null,
        made: (s.setup?.made ?? []).map((m) => ({ kind: m.kind, name: m.name, created: m.created })),
      } : null}
      health={{
        synced: health.synced, waiting: health.waiting,
        attention: health.attention.map((a) => ({ ...a, nextAttemptAt: a.nextAttemptAt.toISOString() })),
      }}
      log={log.map((l) => ({ id: l.id, at: l.createdAt.toISOString(), entity: l.entity, label: l.label, action: l.action, ok: l.ok, message: l.message }))}
    />
  );
}

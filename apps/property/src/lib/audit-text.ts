/** Plain-English wording for audit actions in the property console. Anything not listed reads "entity: what happened". */
const LABELS: Record<string, string> = {
  'tenant.created': 'created the organization',
  'tenant.launched': 'finished setup and launched the workspace',
  'tenant.profile_updated': 'updated the business profile',
  'tenant.branding_updated': 'changed the brand and theme',
  'team.invited': 'invited someone',
  'team.invite_resent': 'resent an invitation',
  'team.invite_revoked': 'revoked an invitation',
  'team.invite_accepted': 'joined the team',
  'team.member_updated': 'changed a team member',
  'platform.org_updated': 'edited the organization',
  'platform.org_suspended': 'suspended the organization',
  'platform.org_reactivated': 'reactivated the organization',
  'platform.org_closed': 'deleted the organization (30-day grace)',
  'platform.org_restored': 'restored the organization',
  'platform.impersonation_started': 'opened a read-only support session',
  'platform.fix_session_started': 'opened a support session to make changes (works as an Admin)',
  'platform.impersonation_ended': 'ended the support session',
  'property.created': 'added a property',
  'lease.created': 'created a lease',
  'lease.sent_for_signature': 'sent a lease for signature',
  'lease.signed': 'signed a lease',
  'lease.signed_on_paper': 'recorded a lease signed on paper',
  'lease.moved_in': 'moved a tenant in',
  'lease.moved_out': 'moved a tenant out',
  'application.submitted': 'submitted a rental application',
  'application.screened': 'screened an application',
  'application.leased': 'turned an application into a lease',
  'application.withdrawn': 'withdrew an application',
  'application.fee_paid': 'recorded an application fee',
  'owner_lead.created': 'added an owner lead',
  'owner_lead.proposal': 'sent a management proposal',
  'owner_agreement.sent': 'sent a management agreement',
  'owner_agreement.signed': 'signed a management agreement',
  'form.added': 'added a form',
  'form.new_version': 'uploaded a new version of a form',
  'form.retired': 'retired a form',
  'form.printed': 'printed a form',
  'payout.prepared': 'prepared an owner payout',
  'payout.approved': 'approved an owner payout',
  'payout.sent': 'sent an owner payout',
  'payout.voided': 'voided an owner payout',
  'bill.entered': 'entered a bill',
  'bill.voided': 'voided a bill',
  'deposit.sent': 'sent a deposit refund',
  'bank_feed.connected': 'connected a bank feed',
  'bank_feed.disconnected': 'disconnected a bank feed',
  'bank_statement.imported': 'imported a bank statement',
  'inspection.final': 'finished an inspection',
};

const HIDDEN_KEYS = new Set(['updatedAt', 'createdAt', 'tenantId', 'id', 'locationId', 'settings', 'onBehalfOfUserId', 'coachUserId']);

/** "lease.sent_for_signature" -> "lease: sent for signature" when there is no wording of its own. */
export function describeAudit(action: string, _changes?: unknown): string {
  const own = LABELS[action];
  if (own) return own;
  const [entity, ...rest] = action.split('.');
  const what = rest.join(' ').replace(/_/g, ' ');
  return what ? `${(entity ?? '').replace(/_/g, ' ')}: ${what}` : action.replace(/[._]/g, ' ');
}

/** Short "field: before → after" lines. */
export function summarizeChanges(changes: unknown, max = 6): string[] {
  if (!changes || typeof changes !== 'object') return [];
  return Object.entries(changes as Record<string, unknown>)
    .filter(([k]) => !HIDDEN_KEYS.has(k))
    .slice(0, max)
    .map(([k, v]) => {
      const name = k.replace(/([A-Z])/g, ' $1').toLowerCase();
      if (v && typeof v === 'object' && 'to' in (v as object)) {
        const { from, to } = v as { from: unknown; to: unknown };
        const fmt = (x: unknown) => (x == null || x === '' ? 'empty' : typeof x === 'object' ? 'updated' : String(x));
        return `${name}: ${fmt(from)} → ${fmt(to)}`;
      }
      return `${name}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`;
    });
}

export function timeAgo(at: Date, now = new Date()): string {
  const s = Math.round((now.getTime() - at.getTime()) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? '' : 's'} ago`;
  return at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

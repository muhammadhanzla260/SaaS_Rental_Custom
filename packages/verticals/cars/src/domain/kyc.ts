/**
 * Driver documents (KYC), pure. Rules say which documents a driver needs (Emirates ID and UAE licence
 * for residents; passport, visa, IDP for some visitors). A requirement is met only by the driver's
 * latest document of that kind that a person verified and that is still valid on the return date.
 */

export const DOC_KINDS = ['emirates_id', 'passport', 'uae_licence', 'home_licence', 'idp', 'visa', 'qid', 'qatar_licence', 'oman_id', 'oman_licence', 'other'] as const;
export type DocKind = (typeof DOC_KINDS)[number];

export const DOC_LABELS: Record<DocKind, string> = {
  emirates_id: 'Emirates ID',
  passport: 'Passport',
  uae_licence: 'UAE driving licence',
  home_licence: 'Home-country driving licence',
  idp: 'International driving permit',
  visa: 'Visa or entry stamp',
  qid: 'Qatar ID',
  qatar_licence: 'Qatar driving licence',
  oman_id: 'Oman resident card',
  oman_licence: 'Oman driving licence',
  other: 'Other document',
};

/** Documents with two sides to photograph. */
export const TWO_SIDED: ReadonlySet<DocKind> = new Set(['emirates_id', 'uae_licence', 'home_licence', 'qid', 'qatar_licence', 'oman_id', 'oman_licence']);

export function isDocKind(k: string): k is DocKind {
  return (DOC_KINDS as readonly string[]).includes(k);
}

export type HeldDoc = { id: string; kind: DocKind; status: 'pending' | 'verified' | 'rejected'; expiresOn: string | null; createdAt: Date | string };

export type RequirementState = 'verified' | 'pending' | 'rejected' | 'expired' | 'expires_during' | 'missing';

export const STATE_LABEL: Record<RequirementState, string> = {
  verified: 'Verified',
  pending: 'Waiting for a check',
  rejected: 'Rejected',
  expired: 'Expired',
  expires_during: 'Expires during the rental',
  missing: 'Missing',
};

/**
 * Where a driver stands on one required document. `pickupDate` / `returnDate` are YYYY-MM-DD in the
 * branch's time zone; a document valid through the return day counts.
 */
export function requirementState(key: string, docs: readonly HeldDoc[], pickupDate: string, returnDate: string): { state: RequirementState; doc: HeldDoc | null } {
  const mine = docs.filter((d) => d.kind === key).sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  const doc = mine[0] ?? null;
  if (!doc) return { state: 'missing', doc };
  if (doc.status === 'rejected') return { state: 'rejected', doc };
  if (doc.expiresOn && doc.expiresOn < pickupDate) return { state: 'expired', doc };
  if (doc.status === 'pending') return { state: 'pending', doc };
  if (doc.expiresOn && doc.expiresOn < returnDate) return { state: 'expires_during', doc };
  return { state: 'verified', doc };
}

/** Age in whole years on a day (both YYYY-MM-DD). */
export function ageOn(dateOfBirth: string, day: string): number {
  const [by, bm, bd] = dateOfBirth.split('-').map(Number) as [number, number, number];
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

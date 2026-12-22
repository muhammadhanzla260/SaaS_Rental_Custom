/**
 * Phase 1: set QuickBooks up on connect, so the owner does nothing there. Fills only the empty company fields from the
 * Rent Hatch workspace, finds (by name) or creates every account Rent Hatch posts to, and creates the fixed items
 * (fees, waiver, discount, tax, tip, card fee, gift card...), each pointing at its account. Ids are saved in the
 * connection's settings, so later syncs make no setup calls. The owner's own account choices (Advanced) are kept.
 */
import { logSync, saveAccountingSetup, type AccountKey, type AccountingProfile, type AccountingSettings, type AccountingSetup, type Db } from '@rental/db';
import type { QboClient } from './quickbooks';
import { ITEM_KEYS, type ItemKey, type Items } from './quickbooks-map';

/** Bump when the list below changes: connected workspaces then check their setup once more. */
export const SETUP_VERSION = 1;

type QboAccount = { Id: string; Name: string; AccountType: string; AccountSubType?: string };
type AccountDef = { key: AccountKey; name: string; type: string; subType: string; find?: (a: QboAccount) => boolean };

export const SETUP_ACCOUNTS: AccountDef[] = [
  { key: 'incomeAccountId', name: 'Rental Income (Rent Hatch)', type: 'Income', subType: 'ServiceFeeIncome' },
  { key: 'feeAccountId', name: 'Fee Income (Rent Hatch)', type: 'Income', subType: 'ServiceFeeIncome' },
  { key: 'waiverAccountId', name: 'Damage Waiver Income (Rent Hatch)', type: 'Income', subType: 'OtherPrimaryIncome' },
  { key: 'discountAccountId', name: 'Discounts Given (Rent Hatch)', type: 'Income', subType: 'DiscountsRefundsGiven' },
  // QuickBooks' own system account: found by its type, created only if a company somehow has none.
  { key: 'depositAccountId', name: 'Undeposited Funds', type: 'Other Current Asset', subType: 'UndepositedFunds', find: (a) => a.AccountSubType === 'UndepositedFunds' },
  { key: 'taxAccountId', name: 'Sales Tax Collected (Rent Hatch)', type: 'Other Current Liability', subType: 'OtherCurrentLiabilities' },
  { key: 'giftCardAccountId', name: 'Gift Card Liability (Rent Hatch)', type: 'Other Current Liability', subType: 'OtherCurrentLiabilities' },
  { key: 'tipsAccountId', name: 'Tips Payable (Rent Hatch)', type: 'Other Current Liability', subType: 'OtherCurrentLiabilities' },
  { key: 'cardFeeAccountId', name: 'Card Fee Income (Rent Hatch)', type: 'Other Income', subType: 'OtherMiscellaneousIncome' },
];

export const SETUP_ITEMS: { key: ItemKey; name: string; account: AccountKey }[] = [
  { key: 'rental', name: 'Rental (Rent Hatch)', account: 'incomeAccountId' },
  { key: 'travel', name: 'Travel fee (Rent Hatch)', account: 'feeAccountId' },
  { key: 'location_fee', name: 'Event location fee (Rent Hatch)', account: 'feeAccountId' },
  { key: 'setup_fee', name: 'Setup surface fee (Rent Hatch)', account: 'feeAccountId' },
  { key: 'overtime', name: 'Overtime (Rent Hatch)', account: 'feeAccountId' },
  { key: 'misc', name: 'Misc fees (Rent Hatch)', account: 'feeAccountId' },
  { key: 'waiver', name: 'Damage waiver (Rent Hatch)', account: 'waiverAccountId' },
  { key: 'discount', name: 'Discount (Rent Hatch)', account: 'discountAccountId' },
  { key: 'tax', name: 'Sales tax (Rent Hatch)', account: 'taxAccountId' },
  { key: 'tip', name: 'Tip (Rent Hatch)', account: 'tipsAccountId' },
  { key: 'card_fee', name: 'Card fee (Rent Hatch)', account: 'cardFeeAccountId' },
  { key: 'gift_card', name: 'Gift card (Rent Hatch)', account: 'giftCardAccountId' },
  { key: 'adjustment', name: 'Adjustment (Rent Hatch)', account: 'incomeAccountId' },
  { key: 'cancellation', name: 'Cancellation (Rent Hatch)', account: 'incomeAccountId' },
];

export type SetupRefs = { accounts: Record<Exclude<AccountKey, 'refundAccountId'>, string> & { refundAccountId?: string }; items: Items };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function fromSettings(s: AccountingSettings): SetupRefs | null {
  if (s.setup?.version !== SETUP_VERSION) return null;
  const accounts = {} as Record<AccountKey, string | undefined>;
  for (const d of SETUP_ACCOUNTS) { if (!s[d.key]) return null; accounts[d.key] = s[d.key]; }
  const items = {} as Items;
  for (const k of ITEM_KEYS) { const id = s.setup.items?.[k]; if (!id) return null; items[k] = { value: id }; }
  return { accounts: { ...(accounts as Record<Exclude<AccountKey, 'refundAccountId'>, string>), refundAccountId: s.refundAccountId }, items };
}

/** Fill the empty company fields only; never overwrite what is set in QuickBooks. Cosmetic: a failure is logged, not fatal. */
async function fillCompany(qbo: QboClient, profile: AccountingProfile): Promise<string[]> {
  const c = await qbo.companyInfo();
  const empty = (v: unknown) => v === undefined || v === null || v === '' || (typeof v === 'object' && !Object.values(v as object).some((x) => typeof x === 'string' && x.trim()));
  const patch: Record<string, unknown> = {};
  const filled: string[] = [];
  if (empty(c.CompanyName) && profile.name) { patch.CompanyName = profile.name.slice(0, 1024); filled.push('name'); }
  if (empty(c.LegalName) && (profile.legalName || profile.name)) { patch.LegalName = (profile.legalName || profile.name).slice(0, 1024); filled.push('legal name'); }
  const a = profile.address;
  if (empty(c.CompanyAddr) && (a.line1 || a.city)) {
    patch.CompanyAddr = { Line1: a.line1 ?? undefined, Line2: a.line2 ?? undefined, City: a.city ?? undefined, CountrySubDivisionCode: a.region ?? undefined, PostalCode: a.postalCode ?? undefined, Country: a.country ?? undefined };
    filled.push('address');
  }
  if (empty(c.PrimaryPhone) && profile.phone) { patch.PrimaryPhone = { FreeFormNumber: profile.phone.slice(0, 30) }; filled.push('phone'); }
  if (empty(c.Email) && profile.email) { patch.Email = { Address: profile.email.slice(0, 100) }; filled.push('email'); }
  if (empty(c.WebAddr) && profile.website) { patch.WebAddr = { URI: profile.website.slice(0, 1000) }; filled.push('website'); }
  if (filled.length) await qbo.update('CompanyInfo', { Id: c.Id, SyncToken: c.SyncToken, sparse: true, ...patch });
  return filled;
}

/**
 * Make sure every account and fixed item exists (and the items point at the right accounts). Cheap after the first
 * time: the saved ids are used without calling QuickBooks unless `force` (the owner's "Check setup again").
 */
export async function ensureSetup(db: Db, tenantId: string, qbo: QboClient, s: AccountingSettings, profile: AccountingProfile, opts: { force?: boolean; userId?: string | null } = {}): Promise<SetupRefs> {
  const cached = opts.force ? null : fromSettings(s);
  if (cached) return cached;

  const made: NonNullable<AccountingSetup['made']> = [];
  try {
    const filled = await fillCompany(qbo, profile);
    if (filled.length) made.push({ kind: 'company', key: 'company', name: `Company ${filled.join(', ')} filled in from Rent Hatch`, created: true });
  } catch (e) {
    await logSync(db, tenantId, { entity: 'setup', action: 'company', ok: false, message: `Company details not filled in: ${(e as Error).message}`, userId: opts.userId });
  }

  const existing = await qbo.accounts();
  const accounts = {} as Record<AccountKey, string>;
  for (const d of SETUP_ACCOUNTS) {
    const own = s.overridden.includes(d.key) ? s[d.key] : undefined;
    if (own) { accounts[d.key] = own; made.push({ kind: 'account', key: d.key, name: existing.find((a) => a.Id === own)?.Name ?? d.name, id: own, created: false }); continue; }
    const found = existing.find((a) => same(a.Name, d.name)) ?? (d.find ? existing.find(d.find) : undefined);
    if (found) { accounts[d.key] = found.Id; made.push({ kind: 'account', key: d.key, name: found.Name, id: found.Id, created: false }); continue; }
    const rec = await qbo.create<QboAccount>('Account', { Name: d.name, AccountType: d.type, AccountSubType: d.subType });
    existing.push(rec);
    accounts[d.key] = rec.Id;
    made.push({ kind: 'account', key: d.key, name: rec.Name ?? d.name, id: rec.Id, created: true });
  }

  const items = await qbo.items();
  const ids = {} as Record<ItemKey, string>;
  for (const d of SETUP_ITEMS) {
    const account = accounts[d.account];
    const found = items.find((i) => same(i.Name, d.name) && i.Type !== 'Category');
    if (found) {
      // Ours, or one with our name: point it at the right account and keep it active.
      if (found.IncomeAccountRef?.value !== account || found.Active === false) {
        await qbo.update('Item', { Id: found.Id, SyncToken: found.SyncToken, sparse: true, Name: found.Name, Active: true, IncomeAccountRef: { value: account } });
      }
      ids[d.key] = found.Id;
      made.push({ kind: 'item', key: d.key, name: found.Name, id: found.Id, created: false });
      continue;
    }
    const rec = await qbo.create<{ Id: string; Name: string }>('Item', { Name: d.name, Type: 'Service', IncomeAccountRef: { value: account }, Taxable: false });
    ids[d.key] = rec.Id;
    made.push({ kind: 'item', key: d.key, name: rec.Name ?? d.name, id: rec.Id, created: true });
  }

  const setup: AccountingSetup = { version: SETUP_VERSION, at: new Date().toISOString(), items: ids, made };
  const next = await saveAccountingSetup(db, tenantId, accounts, setup);
  const createdN = made.filter((m) => m.created && m.kind !== 'company').length;
  await logSync(db, tenantId, {
    entity: 'setup', action: 'check', ok: true, userId: opts.userId,
    message: createdN ? `QuickBooks set up: ${createdN} accounts and items created, ${made.length - createdN} already there.` : 'QuickBooks setup checked: everything was already there.',
  });
  const final = next ? fromSettings(next) : null;
  if (!final) throw new Error('QuickBooks setup could not be saved.');
  return final;
}

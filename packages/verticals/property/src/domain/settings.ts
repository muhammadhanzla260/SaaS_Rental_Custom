/**
 * Property management settings. Business choices live here and can be changed per workspace, and per
 * property where that makes sense. Money safety rules (no overdraft, second person, no editing history)
 * are deliberately not settings.
 */
import { SettingsRegistry } from '@rental/kernel';
import { z } from 'zod';
import { PROPERTY_MESSAGE_TYPES } from './messages';

/** Starting wording of the management agreement. Counsel replaces it in Settings before real use. */
export const DEFAULT_OWNER_AGREEMENT = `1. What we do. You hire us to manage and lease the home named in this document: we market it, screen applicants, sign leases for you, collect rent, arrange repairs and send you a statement each month.

2. Fees. You pay the fees in the fee schedule above. Management fees are taken from rent collected before we pay you.

3. Your money. Rent, deposits and your repair reserve are held in a separate trust account. We keep the repair reserve shown above and ask you to top it up when it is used. If your home is not rented, we return the repair reserve to you, less any repairs already paid from it. Each repair is on your record with its bill.

4. Repairs. We may approve repairs up to the limit in the fee schedule. Above it we ask you first, except in an emergency that threatens people or the home.

5. Your part. You confirm that you own the home or may sign for its owner, that you will keep landlord insurance on it, and that you have told us about the defects you know of.

6. Term and ending it. This agreement starts on the day you sign and continues until either side ends it with 30 days' written notice.

7. Fair housing. We follow federal, state and local fair housing law and cannot act on instructions that break it.

[Placeholder wording: have Texas counsel review before use.]`;

/** Notices the law or the process needs (FCRA adverse action, the signing link, the receipt): never switched off. */
/** A percentage kept in basis points (800 = 8%); the error speaks in percent (QA AM-07). */
const pct = (maxBp: number) => z.number().int().min(0, 'Cannot be below 0%.').max(maxBp, `Up to ${maxBp * 0.01}%.`);

export const REQUIRED_NOTICES = ['prop_application_received', 'prop_application_decision', 'prop_sign_request', 'prop_owner_agreement', 'prop_sign_packet', 'prop_sign_code', 'prop_sign_completed'] as const;

const EDITORS = ['owner', 'admin'] as const;
const minor = z.number().int().min(0);
export const PAYMENT_METHODS = ['ach', 'check', 'money_order', 'cashiers_check', 'transfer_in', 'card'] as const;
/** Card is opt-in: it carries a higher processor fee and chargebacks, so it is off until a business chooses it. */
const DEFAULT_METHODS = ['ach', 'check', 'money_order', 'cashiers_check', 'transfer_in'] as const;
export const PAYOUT_METHODS = ['bank_transfer', 'check'] as const;

export const propertySettings = new SettingsRegistry();

const base = { context: 'property', editRoles: EDITORS, locksAtConfirm: false } as const;
const perProperty = ['workspace', 'property'] as const;

export const P = {
  paymentMethods: propertySettings.define({
    ...base, key: 'property.payment_methods', label: 'Accepted payment methods', description: 'How tenants may pay. "ach" is online bank transfer through the processor; "card" adds credit and debit cards (the card fee is paid as the online-fee settings say).',
    schema: z.array(z.enum(PAYMENT_METHODS)).min(1), default: [...DEFAULT_METHODS], levels: perProperty,
  }),
  allocationOrder: propertySettings.define({
    ...base, key: 'property.allocation_order', label: 'What a payment pays first', description: 'Order in which money is applied to what a tenant owes.',
    schema: z.array(z.enum(['deposit', 'rent'])).length(2).refine((a) => new Set(a).size === 2, 'List each once.'), default: ['deposit', 'rent'], levels: perProperty,
  }),
  clearingDays: propertySettings.define({
    ...base, key: 'property.clearing_days', label: 'Days a payment usually takes to clear', description: 'When to look at money still on hold. Holds lift only when it clears.',
    schema: z.number().int().min(1).max(30), default: 5, levels: perProperty,
  }),
  managementBp: propertySettings.define({
    ...base, key: 'property.management_fee_bp', label: 'Management fee for new properties', description: 'In hundredths of a percent: 800 is 8%.',
    schema: pct(10_000), default: 800, levels: ['workspace'],
  }),
  reserveMinor: propertySettings.define({
    ...base, key: 'property.reserve_minor', label: 'Repair reserve for new properties', description: 'Kept back from each owner payout, per home.',
    schema: minor, default: 50_000, levels: ['workspace'],
  }),
  payoutDay: propertySettings.define({
    ...base, key: 'property.payout_day', label: 'Owner payout day', description: 'Day of the month owners are paid.',
    schema: z.number().int().min(1).max(28), default: 10, levels: ['workspace'],
  }),
  minimumPayoutMinor: propertySettings.define({
    ...base, key: 'property.minimum_payout_minor', label: 'Smallest payout', description: 'Smaller amounts wait for the next payout.',
    schema: minor, default: 0, levels: perProperty,
  }),
  payoutMethod: propertySettings.define({
    ...base, key: 'property.payout_method', label: 'How owners are paid', description: 'Bank transfer needs a verified bank account.',
    schema: z.enum(PAYOUT_METHODS), default: 'bank_transfer', levels: perProperty,
  }),
  minimumFeeMinor: propertySettings.define({
    ...base, key: 'property.minimum_fee_minor', label: 'Minimum monthly fee for new properties', description: 'Charged in months with rent collected, if the percentage fee is lower.',
    schema: minor, default: 12_500, levels: ['workspace'],
  }),
  lateFeeMinor: propertySettings.define({
    ...base, key: 'property.late_fee_minor', label: 'Late fee', description: 'Flat amount. 0 means no late fee. Confirm the legal limit with counsel.',
    schema: minor, default: 0, levels: perProperty,
  }),
  lateFeeGraceDays: propertySettings.define({
    ...base, key: 'property.late_fee_grace_days', label: 'Days after the due date before a late fee', description: 'At least 2 full days (verify with counsel).',
    schema: z.number().int().min(2).max(60), default: 3, levels: perProperty,
  }),
  lateFeeMaxBp: propertySettings.define({
    ...base, key: 'property.late_fee_max_bp', label: 'Largest late fee as a share of rent', description: 'In hundredths of a percent: 1000 is 10%. A placeholder until counsel confirms.',
    schema: pct(2_000), default: 1_000, levels: perProperty,
  }),
  lateFeeCompanyBp: propertySettings.define({
    ...base, key: 'property.late_fee_company_bp', label: 'Your share of late fees', description: 'The rest goes to the owner.',
    schema: pct(10_000), default: 0, levels: perProperty,
  }),
  depositRefundDays: propertySettings.define({
    ...base, key: 'property.deposit_refund_days', label: 'Days to refund a deposit after move-out', description: 'Legal deadline: confirm with counsel.',
    schema: z.number().int().min(1).max(30), default: 30, levels: perProperty,
  }),
  coolingOffHours: propertySettings.define({
    ...base, key: 'property.bank_cooling_off_hours', label: 'Wait after a bank account is verified (hours)', description: 'Protects against a fraudulent change. At least 24.',
    schema: z.number().int().min(24).max(720), default: 72, levels: ['workspace'],
  }),
  rentDueDay: propertySettings.define({
    ...base, key: 'property.rent_due_day', label: 'Rent due day', description: 'Day of the month rent is due.',
    schema: z.number().int().min(1).max(28), default: 1, levels: perProperty,
  }),
  autoBillRent: propertySettings.define({
    ...base, key: 'property.auto_bill_rent', label: 'Bill rent automatically', description: 'Each month, bill every active lease its rent on the due day.',
    schema: z.boolean(), default: true, levels: perProperty,
  }),
  billDaysAhead: propertySettings.define({
    ...base, key: 'property.bill_days_ahead', label: 'Days before the due day to bill', description: 'So tenants see the bill early. 0 bills on the due day.',
    schema: z.number().int().min(0).max(20), default: 5, levels: perProperty,
  }),
  placementFeeMode: propertySettings.define({
    ...base, key: 'property.placement_fee_mode', label: 'Placement fee is', description: 'A share of the first month\'s rent, or a flat amount.',
    schema: z.enum(['percent', 'flat']), default: 'percent', levels: perProperty,
  }),
  placementFeeBp: propertySettings.define({
    ...base, key: 'property.placement_fee_bp', label: 'Placement fee, share of a month\'s rent', description: 'In hundredths of a percent: 5000 is 50%. 0 means none.',
    schema: pct(20_000), default: 5_000, levels: perProperty,
  }),
  placementFeeMinor: propertySettings.define({
    ...base, key: 'property.placement_fee_minor', label: 'Placement fee, flat amount', description: 'Used when the placement fee is flat. 0 means none.',
    schema: minor, default: 0, levels: perProperty,
  }),
  renewalFeeMinor: propertySettings.define({
    ...base, key: 'property.renewal_fee_minor', label: 'Renewal fee', description: 'Charged to the owner when a tenant renews. 0 means none.',
    schema: minor, default: 20_000, levels: perProperty,
  }),
  renewalNoticeDays: propertySettings.define({
    ...base, key: 'property.renewal_notice_days', label: 'Start renewals this many days before a lease ends', description: 'Leases ending within this window are listed for renewal.',
    schema: z.number().int().min(15).max(180), default: 90, levels: perProperty,
  }),
  renewalOfferDays: propertySettings.define({
    ...base, key: 'property.renewal_offer_days', label: 'Days a renewal offer stays open', description: 'After this the offer lapses unless accepted.',
    schema: z.number().int().min(1).max(90), default: 30, levels: perProperty,
  }),
  // Stored as the notices turned OFF, so a notice added in a later release is sent unless someone turns it off.
  noticesOff: propertySettings.define({
    ...base, key: 'property.notices_off', label: 'Notices that are not sent', description: 'Emails and texts to tenants, owners and approvers. Texts need an SMS provider and the person\'s consent.',
    schema: z.array(z.enum(PROPERTY_MESSAGE_TYPES)).refine((v) => !v.some((t) => (REQUIRED_NOTICES as readonly string[]).includes(t)), 'Application, decision and signing notices are always sent.'),
    default: [] as (typeof PROPERTY_MESSAGE_TYPES)[number][], levels: perProperty,
  }),
  noticeTexts: propertySettings.define({
    ...base, key: 'property.notice_texts', label: 'Also send texts', description: 'For notices that have a text version, when an SMS provider is connected.',
    schema: z.boolean(), default: true, levels: perProperty,
  }),
  rentReminderDays: propertySettings.define({
    ...base, key: 'property.rent_reminder_days', label: 'Days before rent is due to remind the tenant', description: '0 means no reminder.',
    schema: z.number().int().min(0).max(15), default: 3, levels: perProperty,
  }),
  deadlineAlertDays: propertySettings.define({
    ...base, key: 'property.deadline_alert_days', label: 'Days before a deadline to alert approvers', description: 'Deposit refunds and similar legal deadlines.',
    schema: z.number().int().min(1).max(30), default: 7, levels: ['workspace'],
  }),
  documentMaxMb: propertySettings.define({
    ...base, key: 'property.document_max_mb', label: 'Largest document or photo (MB)', description: 'Uploads bigger than this are refused. Large photos are shrunk before upload; the host allows 4 MB at most.',
    schema: z.number().int().min(1).max(4), default: 4, levels: ['workspace'],
  }),
  vendorInsuranceRequired: propertySettings.define({
    ...base, key: 'property.vendor_insurance_required', label: 'Vendors need current insurance for new jobs', description: 'A vendor whose insurance has expired, or is not on file, cannot be given a work order.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  vendorW9Required: propertySettings.define({
    ...base, key: 'property.vendor_w9_required', label: 'A W-9 is needed before paying a vendor', description: 'Needed for the 1099s at year end.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  insuranceAlertDays: propertySettings.define({
    ...base, key: 'property.insurance_alert_days', label: 'Days before vendor insurance expires to alert approvers', description: '0 means no alert.',
    schema: z.number().int().min(0).max(90), default: 30, levels: ['workspace'],
  }),
  ownerApprovalMinor: propertySettings.define({
    ...base, key: 'property.owner_approval_minor', label: 'Owner approves repairs above', description: 'A repair or bill costing more than this waits for the owner to approve it. 0 means every repair.',
    schema: minor, default: 50_000, levels: perProperty,
  }),
  staffApprovalMinor: propertySettings.define({
    ...base, key: 'property.staff_approval_minor', label: 'A second team member approves spending above', description: 'Someone other than the person who asked must approve. Applies to every property.',
    schema: minor, default: 100_000, levels: ['workspace'],
  }),
  emergencySkipsOwner: propertySettings.define({
    ...base, key: 'property.emergency_skips_owner', label: 'Urgent repairs above the limit go ahead without asking the owner', description: 'Off: only repairs within the limit go ahead without the owner, urgent or not. On: burst pipes, no heat or a broken lock are fixed at any cost, and the owner is told by email.',
    schema: z.boolean(), default: false, levels: perProperty,
  }),
  maintenanceMarkupBp: propertySettings.define({
    ...base, key: 'property.maintenance_markup_bp', label: 'Maintenance fee on vendor bills', description: 'Added to what the owner pays, in hundredths of a percent: 1000 is 10%. 0 means none. Must be in the management agreement.',
    schema: pct(5_000), default: 0, levels: perProperty,
  }),
  jobLinkDays: propertySettings.define({
    ...base, key: 'property.job_link_days', label: 'Days a vendor job link works', description: 'After this the vendor needs a new link.',
    schema: z.number().int().min(1).max(180), default: 30, levels: ['workspace'],
  }),
  vendorSeesTenant: propertySettings.define({
    ...base, key: 'property.vendor_sees_tenant', label: "Vendors see the tenant's name and phone", description: 'So they can arrange access directly.',
    schema: z.boolean(), default: true, levels: perProperty,
  }),
  minimumFeeAuto: propertySettings.define({
    ...base, key: 'property.minimum_fee_auto', label: 'Charge the minimum fee automatically', description: 'On the 1st, for the month just ended. Off means a person runs it at month end.',
    schema: z.boolean(), default: false, levels: ['workspace'],
  }),
  onlinePayments: propertySettings.define({
    ...base, key: 'property.online_payments', label: 'Tenants can pay online', description: 'Needs a payment processor connected.',
    schema: z.boolean(), default: true, levels: perProperty,
  }),
  autopayAllowed: propertySettings.define({
    ...base, key: 'property.autopay_allowed', label: 'Tenants can set up autopay', description: 'Rent is taken on a day the tenant picks, up to a limit they set.',
    schema: z.boolean(), default: true, levels: perProperty,
  }),
  onlineFeePayer: propertySettings.define({
    ...base, key: 'property.online_fee_payer', label: 'Who pays the online payment fee', description: 'A fee paid by the tenant is added on top. Confirm with counsel before charging tenants.',
    schema: z.enum(['company', 'tenant']), default: 'company', levels: perProperty,
  }),
  onlineFeeFlatMinor: propertySettings.define({
    ...base, key: 'property.online_fee_flat_minor', label: 'Online fee: flat part', description: 'In cents, per payment.',
    schema: minor.max(10_000), default: 0, levels: perProperty,
  }),
  onlineFeeBp: propertySettings.define({
    ...base, key: 'property.online_fee_bp', label: 'Online fee: percentage part', description: 'In hundredths of a percent.',
    schema: pct(1_000), default: 0, levels: perProperty,
  }),
  returnedFeeMinor: propertySettings.define({
    ...base, key: 'property.returned_fee_minor', label: 'Fee for a bounced payment', description: 'In cents; 0 means none. Texas allows up to $30: confirm with counsel.',
    schema: minor.max(10_000), default: 3_000, levels: perProperty,
  }),
  returnedFeeCompanyBp: propertySettings.define({
    ...base, key: 'property.returned_fee_company_bp', label: 'Your share of bounced-payment fees', description: 'The rest goes to the owner.',
    schema: pct(10_000), default: 10_000, levels: perProperty,
  }),
  certifiedAfterReturns: propertySettings.define({
    ...base, key: 'property.certified_after_returns', label: 'Certified funds only after this many bounced payments', description: 'Counted over the last 12 months. 0 means never.',
    schema: z.number().int().min(0).max(10), default: 2, levels: perProperty,
  }),
  statementPdfEmail: propertySettings.define({
    ...base, key: 'property.statement_pdf_email', label: 'Attach the statement PDF to the owner email', description: 'Off sends only a link to the owner portal.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  form1099ThresholdMinor: propertySettings.define({
    ...base, key: 'property.form_1099_threshold_minor', label: '1099 threshold', description: 'In cents. The IRS threshold is $2,000 for payments from 2026 ($600 before). Confirm with your tax adviser.',
    schema: minor.max(10_000_000), default: 200_000, levels: ['workspace'],
  }),
  applicationFeeMinor: propertySettings.define({
    ...base, key: 'property.application_fee_minor', label: 'Application fee for new listings', description: 'In cents; 0 means none. Each listing can change it.',
    schema: minor.max(50_000), default: 5_000, levels: ['workspace'],
  }),
  listingDepositBp: propertySettings.define({
    ...base, key: 'property.listing_deposit_bp', label: 'Deposit on new listings', description: 'For a listing made by itself after approval, as a share of one month\'s rent (10000 is one full month). Each listing can change it.',
    schema: z.number().int().min(0).max(30_000), default: 10_000, levels: ['workspace'],
  }),
  autoListApproved: propertySettings.define({
    ...base, key: 'property.auto_list_approved', label: 'List a home by itself once it is approved', description: 'When the onboarding or turnover checklist is approved, the home goes live on the rentals page with what is on file. Off: someone adds the listing on Leasing.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  feeBeforeScreening: propertySettings.define({
    ...base, key: 'property.fee_before_screening', label: 'Screen only after the fee is paid or waived', description: 'Stops paying for screening reports nobody paid for.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  screeningRequired: propertySettings.define({
    ...base, key: 'property.screening_required', label: 'A screening report is needed before approving', description: 'Credit, eviction and criminal history through the screening provider.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  incomeMultipleBp: propertySettings.define({
    ...base, key: 'property.income_multiple_bp', label: 'Income needed, as times the rent', description: 'Shown on the application and the screening summary. 30000 is 3 times.',
    schema: z.number().int().min(0).max(100_000, 'Up to 10 times the rent.'), default: 30_000, levels: ['workspace'],
  }),
  signLinkDays: propertySettings.define({
    ...base, key: 'property.sign_link_days', label: 'Days a lease signing link works', description: 'A new link can be sent at any time.',
    schema: z.number().int().min(1).max(60), default: 14, levels: ['workspace'],
  }),
  ownerAgreementText: propertySettings.define({
    ...base, key: 'property.owner_agreement_text', label: 'Management agreement wording', description: 'The terms an owner signs from the proposal link, after the rent and fee schedule. Have counsel approve it.',
    schema: z.string().trim().min(50, 'Write the agreement terms.').max(30_000), default: DEFAULT_OWNER_AGREEMENT, levels: ['workspace'],
  }),
  payInstructions: propertySettings.define({
    ...base, key: 'property.pay_instructions', label: 'How to pay you by check or bank transfer', description: 'Who checks are made out to, where to mail them, and your bank transfer details. Shown to owners on the payment page when online payment is off. Needed before a proposal can be sent without online payment.',
    schema: z.string().trim().max(1000), default: '', levels: ['workspace'],
  }),
  iabsUrl: propertySettings.define({
    ...base, key: 'property.iabs_url', label: 'Link to your IABS notice', description: 'Your filled-in Information About Brokerage Services form. When set, it goes out with every proposal and is recorded as given.',
    schema: z.union([z.literal(''), z.url({ protocol: /^https$/, error: 'Enter a link that starts with https://.' }).max(500)]), default: '', levels: ['workspace'],
  }),
  brokerLicense: propertySettings.define({
    ...base, key: 'property.broker_license', label: 'Brokerage license number', description: 'Your TREC license number. It fills in on forms that ask for it.',
    schema: z.string().trim().max(40), default: '', levels: ['workspace'],
  }),
  trecNotices: propertySettings.define({
    ...base, key: 'property.trec_notices', label: 'Show the TREC notices on public pages', description: 'For Texas brokers: links to your Information About Brokerage Services and the Consumer Protection Notice on your rentals, applications, owner proposals, signing pages and portals, with the wording TREC asks for.',
    schema: z.boolean(), default: false, levels: ['workspace'],
  }),
  consumerNoticeUrl: propertySettings.define({
    ...base, key: 'property.consumer_notice_url', label: 'Link to the Consumer Protection Notice', description: "TREC's own page for the notice, or your copy of it.",
    schema: z.url({ protocol: /^https$/, error: 'Enter a link that starts with https://.' }).max(500), default: 'https://www.trec.texas.gov/forms/consumer-protection-notice', levels: ['workspace'],
  }),
  signCodeRequired: propertySettings.define({
    ...base, key: 'property.sign_code_required', label: 'Ask for an email code before signing', description: 'Each signer types a one-time code sent to their email, so the signature is tied to that inbox. Recorded on the signature page.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  signReminderDays: propertySettings.define({
    ...base, key: 'property.sign_reminder_days', label: 'Days before reminding a signer', description: 'One reminder, if they have not signed. 0 means no reminder.',
    schema: z.number().int().min(0).max(30), default: 3, levels: ['workspace'],
  }),
  signedNextSteps: propertySettings.define({
    ...base, key: 'property.signed_next_steps', label: 'Do the next steps when an owner signs', description: 'Starts onboarding, asks the owner for the repair reserve and emails their owner login.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  reserveRefundNote: propertySettings.define({
    ...base, key: 'property.reserve_refund_note', label: 'Refund promise for the repair reserve', description: 'Shown on the proposal, the payment page and the emails. Leave blank to leave it out.',
    schema: z.string().trim().max(300), default: 'Fully refundable if your home is not rented. Only repairs already paid from it are taken off.', levels: ['workspace'],
  }),
  lateFeeAuto: propertySettings.define({
    ...base, key: 'property.late_fee_auto', label: 'Charge late fees automatically', description: 'Each day, for rent still unpaid after the grace days. Off means a person presses the button.',
    schema: z.boolean(), default: false, levels: ['workspace'],
  }),
  moveInItems: propertySettings.define({
    ...base, key: 'property.move_in_items', label: 'Move-in checklist', description: 'Steps ticked by hand at move-in. Lease signed, disclosures, deposit and first rent are checked by themselves.',
    schema: z.array(z.string().trim().min(2).max(120)).max(30),
    default: ['Smoke alarms tested and working', 'Rekeyed since the last tenant', 'Move-in condition report with photos', "Renter's insurance proof received", 'Utilities moved to the tenant', 'Keys and remotes handed over'],
    levels: ['workspace'],
  }),
  owners1099Misc: propertySettings.define({
    ...base, key: 'property.owners_1099_misc', label: 'Prepare 1099-MISC for owners (rents)', description: 'Property managers usually report rents collected for owners. Confirm with your tax adviser.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  lateFeeNoticeText: propertySettings.define({
    ...base, key: 'property.late_fee_notice_text', label: 'Late-fee wording in the rent-late notice', description: 'Added to the rent-late email. {late_fee} and {grace_days} are filled in. Leave blank to leave it out. Have counsel check it matches your leases.',
    schema: z.string().trim().max(600).refine((v) => (v.match(/{[^}]*}/g) ?? []).every((p) => p === '{late_fee}' || p === '{grace_days}'), 'Only {late_fee} and {grace_days} can be filled in.'), default: 'Under your lease, a late fee of {late_fee} is charged when rent is still unpaid {grace_days} days after it is due.', levels: perProperty,
  }),
  staffMfaAll: propertySettings.define({
    ...base, key: 'property.staff_mfa_all', label: 'Everyone on the team uses two-step sign-in', description: 'Trust money and tenant records: recommended on. Owners and admins always need it.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  depositWorkingDays: propertySettings.define({
    ...base, key: 'property.deposit_working_days', label: 'Working days to deposit a payment', description: 'TREC: by the close of the second working day after receipt, unless agreed otherwise in writing. Payments not deposited in time are flagged.',
    schema: z.number().int().min(1).max(10), default: 2, levels: ['workspace'],
  }),
  statementDueDay: propertySettings.define({
    ...base, key: 'property.statement_due_day', label: 'Owner statements are due by this day of the next month', description: 'Used for "on-time owner statements" on the dashboard.',
    schema: z.number().int().min(1).max(28), default: 10, levels: ['workspace'],
  }),
  servicingCostMinor: propertySettings.define({
    ...base, key: 'property.servicing_cost_minor', label: 'Direct servicing cost per occupied home per month', description: 'For "contribution per occupied home" on the dashboard. The plan assumes $24.',
    schema: minor.max(100_000_00), default: 2400, levels: ['workspace'],
  }),
  complianceSecondPerson: propertySettings.define({
    ...base, key: 'property.compliance_second_person', label: 'A different person approves a compliance review', description: 'The person who prepares a review cannot approve it. Recommended on; turn off only while one person runs everything.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  complianceDueDays: propertySettings.define({
    ...base, key: 'property.compliance_due_days', label: 'Days after a period ends to finish its review', description: 'Weekly, monthly and quarterly reviews are due this many days after the period ends.',
    schema: z.number().int().min(0).max(30), default: 5, levels: ['workspace'],
  }),
  requireOnboardingApproval: propertySettings.define({
    ...base, key: 'property.require_onboarding_approval', label: 'A property is approved before it is marketed', description: 'A listing can be published only after the owner onboarding checklist is approved by a second person.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  requireTurnoverApproval: propertySettings.define({
    ...base, key: 'property.require_turnover_approval', label: 'A home between tenants is approved before it is re-listed', description: 'While a turnover checklist is open (keys back, rekey, smoke alarms, repairs), the home cannot be re-listed.',
    schema: z.boolean(), default: true, levels: ['workspace'],
  }),
  businessHours: propertySettings.define({
    ...base, key: 'property.business_hours', label: 'Office hours', description: 'Hours in the workspace time zone, 24-hour clock, Monday to Friday. Repairs reported outside these hours go to the person on call.',
    schema: z.object({ start: z.number().int().min(0).max(23), end: z.number().int().min(1).max(24) }).refine((h) => h.end > h.start, 'Closing must be after opening.'),
    default: { start: 8, end: 18 }, levels: ['workspace'],
  }),
  emergencyAckMinutes: propertySettings.define({
    ...base, key: 'property.emergency_ack_minutes', label: 'Minutes to acknowledge an emergency repair', description: 'If nobody acknowledges it in time, the person on call and the approvers are alerted again.',
    schema: z.number().int().min(5).max(24 * 60), default: 60, levels: ['workspace'],
  }),
  routineAckBusinessDays: propertySettings.define({
    ...base, key: 'property.routine_ack_business_days', label: 'Working days to acknowledge a routine repair', description: 'The plan\'s service target is one working day.',
    schema: z.number().int().min(1).max(10), default: 1, levels: ['workspace'],
  }),
  ownerReplyHours: propertySettings.define({
    ...base, key: 'property.owner_reply_hours', label: 'Hours an owner has to answer a spending request', description: 'After this the office is told to call the owner. Emergencies use a quarter of this time.',
    schema: z.number().int().min(1).max(14 * 24), default: 48, levels: perProperty,
  }),
  vendorReplyHours: propertySettings.define({
    ...base, key: 'property.vendor_reply_hours', label: 'Hours a vendor has to accept a job', description: 'After this the office is told; if a backup vendor is set, the job can go to them. Emergencies use a quarter of this time.',
    schema: z.number().int().min(1).max(7 * 24), default: 24, levels: ['workspace'],
  }),
  decisionDays: propertySettings.define({
    ...base, key: 'property.application_decision_days', label: 'Days to decide on an application', description: 'Texas: an applicant not told within 7 days is treated as rejected. Overdue applications are flagged.',
    schema: z.number().int().min(1).max(30), default: 7, levels: ['workspace'],
  }),
  refundFeeWhenDeclined: propertySettings.define({
    ...base, key: 'property.refund_fee_when_declined', label: 'Refund the application fee when an application is declined', description: 'Off when the fee only pays for screening. When on, the refund gets a due date.',
    schema: z.boolean(), default: false, levels: ['workspace'],
  }),
  feeRefundDays: propertySettings.define({
    ...base, key: 'property.fee_refund_days', label: 'Days to refund an application fee or deposit', description: 'Texas: 30 days after rejection.',
    schema: z.number().int().min(1).max(60), default: 30, levels: ['workspace'],
  }),
  accommodationDays: propertySettings.define({
    ...base, key: 'property.accommodation_response_days', label: 'Days to answer an accommodation request', description: 'Answer promptly; HUD guidance treats long delays as a denial.',
    schema: z.number().int().min(1).max(30), default: 10, levels: ['workspace'],
  }),
  disputeDays: propertySettings.define({
    ...base, key: 'property.dispute_response_days', label: 'Days to answer an owner or tenant dispute', description: 'The dispute is flagged when it is not answered in time.',
    schema: z.number().int().min(1).max(60), default: 10, levels: ['workspace'],
  }),
  complaintDays: propertySettings.define({
    ...base, key: 'property.complaint_response_days', label: 'Days to answer a complaint', description: 'A regulator\'s request can set its own date: change it on the complaint.',
    schema: z.number().int().min(1).max(60), default: 10, levels: ['workspace'],
  }),
};

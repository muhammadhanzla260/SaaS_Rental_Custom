'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { customerSchema } from '@rental/kernel';
import { PROPERTY_MESSAGE_TYPES, type PropertyPermission as Permission } from '@rental/property';
import { createCustomer, readUpload } from '@rental/platform';
import { listOwnerLeads, setVerifiedPhone } from '@rental/property/server';
import { type ActionResult, parseMajor } from '@rental/kernel';
import { P, propertySettings, REQUIRED_NOTICES } from '@rental/property';
import {
  addPayoutAccount, approveDisposition, markRefundSent, prepareDisposition, recordMoveOut, chargeLateFees, chargeMinimumFees, approvePayoutBatch, approveReconciliation, importBankStatement, issueOwnerStatements, matchByHand, prepareReconciliation, clearReceipt, createLease, createProperty, listProperties, markPayoutBatchSent, postCharge,
  preparePayoutBatch, recordManualReceipt, returnReceipt, setPropertySetting, repayFeesToTrust, setupTrustAccounting, transferEarnedFees, unitOf, verifyPayoutAccount,
  voidPayoutBatch, offerRenewal, decideRenewal, addOwnerFee, waiveOwnerFee, collectOwnerFees,
  uploadDocument, updateDocument, removeDocument, saveVendor, DOCUMENT_SUBJECTS, DOCUMENT_KINDS, W9_STATUSES,
  createWorkOrder, setEstimate, assessWorkOrder, assignVendor, scheduleWorkOrder, completeWorkOrder, cancelWorkOrder, addWorkOrderNote, decideStaffApproval, recordOwnerApproval,
  WO_CATEGORIES, WO_PRIORITIES, addBill, acceptBill, voidBill, prepareVendorPayments, approveVendorPayments, voidVendorPayments, markVendorPaymentsSent,
  requestOwnerContribution, returnOwnerReserve, returnOwnerContribution, returnMoneyOut, MONEY_OUT_REASONS, refundPayment, resolvePaymentIssue, testDispute, voidReceipt, PAYMENT_SOURCES, recordOwnerContribution, clearOwnerContribution, cancelOwnerContribution,
  connectStripeGateway, connectTestGateway, setGatewayEnabled, testBankEvent, resumeAutopay, cancelAutopay, setCertifiedFunds,
  saveTaxProfile, mark1099Filed,
  saveListing, setListingStatus, addListingPhoto, removeListingPhoto, saveDisclosure, setApplicationFee, runScreening, decideApplication, withdrawApplication,
  leaseFromApplication, sendForSignature, recordPaperSignature, tickMoveInItem, completeMoveIn,
  saveConnection, removeConnection, recordScreeningResult, recordDeposit, setDepositException, createOwnerLead, moveOwnerLead, markOwnerLeadSigned, updateOwnerLeadNotes, markReferralAsked, LEAD_STAGES, LEAD_SOURCES, addComplianceReview, prepareComplianceReview, approveComplianceReview, markCorrected, setFeeTerms, saveCustomField, saveCustomValues, setBookLock, setRenewalAssignee, checkImport, runImport, CUSTOM_ENTITIES, CUSTOM_KINDS,
} from '@rental/property/server';
import { CONNECTION_KINDS, FEE_MODES, providerById } from '@rental/property';
import { ActionError, requirePermission } from '../context';
import { db } from '../db';
import { run } from './run';

type Ctx = Awaited<ReturnType<typeof requirePermission>>;
const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const uuid = (f: FormData, k: string) => z.uuid().parse(text(f, k));

/** "1,800.00" as cents. */
function cents(f: FormData, k: string): number {
  const v = text(f, k).replaceAll(',', '').replace(/^\$/, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(v)) throw new ActionError('Enter an amount like 1800 or 1800.50.');
  return parseMajor(v, 'USD').amount;
}

/** A percentage typed by a person, as hundredths of a percent. */
function basisPoints(f: FormData, k: string): number {
  const v = text(f, k);
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(v) || Number(v) > 100) throw new ActionError('Enter a percentage from 0 to 100.');
  return parseMajor(v, 'USD').amount;
}

async function act(slug: string, permission: Permission, fn: (ctx: Ctx) => Promise<string>): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, permission);
    if (!ctx.tenant.verticals.includes('property')) throw new ActionError('This workspace does not manage property.');
    try {
      const message = await fn(ctx);
      revalidatePath(`/${slug}`, 'layout');
      return { ok: true, message };
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the values and try again.' };
      throw e;
    }
  });
}

const newPerson = (ctx: Ctx, name: string, email: string) => {
  const [firstName, ...rest] = name.split(/\s+/);
  return createCustomer(db, ctx.tenant.id, ctx.actor, customerSchema.parse({ firstName, lastName: rest.join(' ') || '-', email, address: { country: 'US' } }));
};

export async function setupTrustAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    const bank = (p: string) => ({
      institution: text(f, `${p}Institution`), title: text(f, `${p}Title`), routingNumber: text(f, `${p}Routing`), accountNumber: text(f, `${p}Account`),
    });
    await setupTrustAccounting(db, ctx.tenant.id, ctx.actor, { trust: bank('trust'), operating: bank('operating') });
    return 'Accounts set up';
  });
}

export async function addPropertyAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const code = text(f, 'code').toUpperCase();
    const input = {
      code, name: text(f, 'name'), line1: text(f, 'line1'), city: text(f, 'city'), region: text(f, 'region') || 'TX',
      use: text(f, 'use') === 'commercial' ? ('commercial' as const) : ('residential' as const), county: text(f, 'county') || null, postalCode: text(f, 'postalCode') || null,
      managementBp: basisPoints(f, 'fee'), reserveTargetMinor: cents(f, 'reserve'), minimumMinor: cents(f, 'minimum'), startsOn: text(f, 'startsOn'),
    };
    const pickedOwner = text(f, 'ownerPartyId');
    if (!code || !input.name || !input.line1 || !input.city || (!pickedOwner && (!text(f, 'ownerName') || !text(f, 'ownerEmail')))) throw new ActionError('Fill in every field, and choose the owner who signed or enter a new one.');
    if (pickedOwner && !(await listOwnerLeads(db, ctx.tenant.id)).some((l) => l.stage === 'signed' && l.ownerPartyId === pickedOwner)) throw new ActionError('That owner has not signed an agreement.');
    // Checked before the owner is created, so a repeated code leaves nobody behind.
    if ((await listProperties(db, ctx.tenant.id)).some((p) => p.code === code)) throw new ActionError('That property code is already used.');
    const ownerId = pickedOwner || (await newPerson(ctx, text(f, 'ownerName'), text(f, 'ownerEmail'))).id;
    await createProperty(db, ctx.tenant.id, ctx.actor, { ...input, owners: [{ partyId: ownerId, shareBp: 10_000 }] });
    return 'Property added';
  });
}

export async function addLeaseAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const propertyId = uuid(f, 'propertyId');
    const rentMinor = cents(f, 'rent');
    const property = (await listProperties(db, ctx.tenant.id)).find((p) => p.id === propertyId);
    if (!property) throw new ActionError('Property not found.');
    if (property.leaseId) throw new ActionError('This property already has a tenant.');
    if (!rentMinor || !text(f, 'tenantName') || !text(f, 'tenantEmail')) throw new ActionError('Fill in every field.');
    const tenant = await newPerson(ctx, text(f, 'tenantName'), text(f, 'tenantEmail'));
    await createLease(db, ctx.tenant.id, ctx.actor, { unitId: await unitOf(db, ctx.tenant.id, propertyId), tenantPartyId: tenant.id, startsOn: text(f, 'startsOn'), rentMinor,
      termEndsOn: text(f, 'termEndsOn') || null, chargePlacementFee: f.get('existing') !== 'on' });
    return 'Lease added';
  });
}

export async function billAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const code = z.enum(['rent', 'deposit']).parse(text(f, 'code'));
    const id = await postCharge(db, ctx.tenant.id, ctx.actor, { leaseId: uuid(f, 'leaseId'), code, amountMinor: cents(f, 'amount'), dueOn: text(f, 'dueOn') });
    return id ? 'Billed' : 'Already billed for that date';
  });
}

export async function recordPaymentAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    await recordManualReceipt(db, ctx.tenant.id, ctx.actor, {
      leaseId: uuid(f, 'leaseId'), amountMinor: cents(f, 'amount'),
      method: z.enum(['check', 'money_order', 'cashiers_check', 'transfer_in']).parse(text(f, 'method')),
      // Made when the form was shown, so pressing twice records once.
      idempotencyKey: `manual:${text(f, 'key') || randomUUID()}`,
      receivedOn: text(f, 'receivedOn') || undefined,
      again: f.get('again') === 'on',
    });
    return 'Payment recorded';
  });
}

export async function clearPaymentAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => ((await clearReceipt(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'))) ? 'Marked cleared' : 'Nothing to change'));
}

export async function bouncePaymentAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => ((await returnReceipt(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), 'MANUAL')) ? 'Marked bounced and reversed' : 'Nothing to change'));
}

/** Typed in by mistake: taken out of the books, with no bounced-payment fee for the tenant. */
export async function voidPaymentAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => { await voidReceipt(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'reason')); return 'Payment undone. The tenant owes it again.'; });
}

/** Send an online payment, or part of it, back to the card or bank that paid. */
export async function refundPaymentAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    const r = await refundPayment(db, ctx.tenant.id, ctx.actor, { key: uuid(f, 'key'), source: z.enum(PAYMENT_SOURCES).parse(text(f, 'source')), paymentId: uuid(f, 'id'), amountMinor: cents(f, 'amount'), reason: text(f, 'reason') });
    return `${r.status === 'done' ? `${r.amount} refunded.` : `Refund of ${r.amount} is on its way.`}${r.topUp ? ' The fee was already in your operating account: move the same amount back to trust at the bank.' : ''}`;
  });
}

export async function resolveIssueAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => { await resolvePaymentIssue(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'note')); return 'Marked as dealt with.'; });
}

/** Test processor only: pretend the payer's bank opened or decided a chargeback. */
export async function testDisputeAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const outcome = z.enum(['open', 'won', 'lost']).parse(text(f, 'outcome'));
    await testDispute(db, ctx.tenant.id, ctx.actor, z.enum(PAYMENT_SOURCES).parse(text(f, 'source')), uuid(f, 'id'), outcome);
    return { open: 'Chargeback opened (test).', won: 'Chargeback won (test). The money is back.', lost: 'Chargeback lost (test).' }[outcome];
  });
}

/** A payment we sent came back or never left. */
export async function moneyOutReturnAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    const r = await returnMoneyOut(db, ctx.tenant.id, ctx.actor, { kind: text(f, 'kind') as 'payout', id: uuid(f, 'id'), reason: text(f, 'reason') as keyof typeof MONEY_OUT_REASONS, note: text(f, 'note') });
    return `${r.amount} for ${r.name} is back in the books. It can be paid again.`;
  });
}

export async function contributionBackAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => { await returnOwnerContribution(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { why: text(f, 'why') as 'bounced', note: text(f, 'note') }); return 'Taken back. The owner owes it again.'; });
}

export async function transferFeesAction(slug: string, _: unknown, _f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const moved = await transferEarnedFees(db, ctx.tenant.id, ctx.actor);
    return moved ? 'Fees recorded as moved. Make the same transfer at the bank.' : 'No cleared fees to move';
  });
}

export async function repayFeesAction(slug: string, _: unknown, _f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const paid = await repayFeesToTrust(db, ctx.tenant.id, ctx.actor);
    return paid ? 'Repayment recorded. Make the same transfer from operating to trust at the bank.' : 'Nothing is owed to the trust account';
  });
}

export async function prepareBatchAction(slug: string, _: unknown, _f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const r = await preparePayoutBatch(db, ctx.tenant.id, ctx.actor);
    const skipped = r.skipped.length ? ` ${r.skipped.length} skipped: ${r.skipped[0]!.reason}.` : '';
    if (!r.count) return `Nothing to pay.${skipped}`;
    return `Prepared ${r.count}; another person approves it.${skipped}`;
  });
}

export async function approveBatchAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    try {
      await approvePayoutBatch(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    } catch (e) {
      if (/NOT_RECONCILED/.test((e as { cause?: Error }).cause?.message ?? '')) throw new ActionError('Approve last month under Month end first.');
      throw e;
    }
    return 'Approved. Now pay at the bank, then mark it sent.';
  });
}

export async function voidBatchAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    await voidPayoutBatch(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    return 'Batch voided';
  });
}

export async function markSentAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    await markPayoutBatchSent(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    return 'Marked sent';
  });
}

export async function verifyPhoneAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    await setVerifiedPhone(db, ctx.tenant.id, ctx.actor, uuid(f, 'partyId'), text(f, 'phone'));
    return 'Phone number recorded';
  });
}

export async function addBankAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const r = await addPayoutAccount(db, ctx.tenant.id, ctx.actor, {
      partyId: uuid(f, 'partyId'), holderName: text(f, 'holderName'), routingNumber: text(f, 'routing'), accountNumber: text(f, 'account'),
      accountType: z.enum(['checking', 'savings']).parse(text(f, 'accountType')),
    });
    return r.usedByAnotherPerson ? 'Saved. Warning: this account number is also on another person.' : 'Saved. Another person must verify it.';
  });
}

export async function verifyBankAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    await verifyPayoutAccount(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { method: 'callback_known_number', note: text(f, 'note') });
    return 'Account verified; the waiting period has started';
  });
}

export async function saveSettingsAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'settings.manage', async (ctx) => {
    const whole = (k: string) => {
      const v = text(f, k);
      if (!/^\d{1,4}$/.test(v)) throw new ActionError('Enter a whole number.');
      return Number(v);
    };
    const first = z.enum(['deposit', 'rent']).parse(text(f, 'first'));
    const values: [string, unknown][] = [
      [P.paymentMethods.key, f.getAll('methods').map(String)],
      [P.allocationOrder.key, first === 'deposit' ? ['deposit', 'rent'] : ['rent', 'deposit']],
      [P.clearingDays.key, whole('clearingDays')],
      [P.managementBp.key, basisPoints(f, 'fee')],
      [P.reserveMinor.key, cents(f, 'reserve')],
      [P.payoutDay.key, whole('payoutDay')],
      [P.minimumPayoutMinor.key, cents(f, 'minimumPayout')],
      [P.payoutMethod.key, text(f, 'payoutMethod')],
      [P.coolingOffHours.key, whole('coolingOff')],
      [P.minimumFeeMinor.key, cents(f, 'minimumFee')],
      [P.lateFeeMinor.key, cents(f, 'lateFee')],
      [P.lateFeeGraceDays.key, whole('graceDays')],
      [P.lateFeeMaxBp.key, basisPoints(f, 'lateFeeMax')],
      [P.lateFeeCompanyBp.key, basisPoints(f, 'lateFeeShare')],
      [P.depositRefundDays.key, whole('refundDays')],
      [P.rentDueDay.key, whole('rentDueDay')],
      [P.autoBillRent.key, f.get('autoBill') === 'on'],
      [P.billDaysAhead.key, whole('billDaysAhead')],
      [P.placementFeeMode.key, z.enum(['percent', 'flat']).parse(text(f, 'placementMode'))],
      [P.placementFeeBp.key, basisPoints(f, 'placementPct')],
      [P.placementFeeMinor.key, cents(f, 'placementFlat')],
      [P.renewalFeeMinor.key, cents(f, 'renewalFee')],
      [P.renewalNoticeDays.key, whole('renewalNotice')],
      [P.renewalOfferDays.key, whole('offerDays')],
      [P.minimumFeeAuto.key, f.get('minimumAuto') === 'on'],
      [P.noticesOff.key, PROPERTY_MESSAGE_TYPES.filter((t) => !(REQUIRED_NOTICES as readonly string[]).includes(t) && !f.getAll('notices').map(String).includes(t))],
      [P.noticeTexts.key, f.get('noticeTexts') === 'on'],
      [P.rentReminderDays.key, whole('rentReminderDays')],
      [P.deadlineAlertDays.key, whole('deadlineAlertDays')],
      [P.vendorInsuranceRequired.key, f.get('vendorInsurance') === 'on'],
      [P.vendorW9Required.key, f.get('vendorW9') === 'on'],
      [P.insuranceAlertDays.key, whole('insuranceAlertDays')],
      [P.documentMaxMb.key, whole('documentMaxMb')],
      [P.ownerApprovalMinor.key, cents(f, 'ownerApproval')],
      [P.staffApprovalMinor.key, cents(f, 'staffApproval')],
      [P.emergencySkipsOwner.key, f.get('emergencySkips') === 'on'],
      [P.maintenanceMarkupBp.key, basisPoints(f, 'markupPct')],
      [P.jobLinkDays.key, whole('jobLinkDays')],
      [P.vendorSeesTenant.key, f.get('vendorSeesTenant') === 'on'],
      [P.onlinePayments.key, f.get('onlinePayments') === 'on'],
      [P.autopayAllowed.key, f.get('autopayAllowed') === 'on'],
      [P.onlineFeePayer.key, z.enum(['company', 'tenant']).parse(text(f, 'onlineFeePayer'))],
      [P.onlineFeeFlatMinor.key, cents(f, 'onlineFeeFlat')],
      [P.onlineFeeBp.key, basisPoints(f, 'onlineFeePct')],
      [P.returnedFeeMinor.key, cents(f, 'returnedFee')],
      [P.returnedFeeCompanyBp.key, basisPoints(f, 'returnedFeeShare')],
      [P.certifiedAfterReturns.key, whole('certifiedAfter')],
      [P.statementPdfEmail.key, f.get('statementPdf') === 'on'],
      [P.form1099ThresholdMinor.key, cents(f, 'threshold1099')],
      [P.owners1099Misc.key, f.get('owners1099') === 'on'],
      [P.applicationFeeMinor.key, cents(f, 'applicationFee')],
      [P.listingDepositBp.key, basisPoints(f, 'listingDepositPct')],
      [P.autoListApproved.key, f.get('autoListApproved') === 'on'],
      [P.feeBeforeScreening.key, f.get('feeBeforeScreening') === 'on'],
      [P.screeningRequired.key, f.get('screeningRequired') === 'on'],
      [P.incomeMultipleBp.key, Math.round(Number(text(f, 'incomeMultiple') || '0') * 10_000)],
      [P.signLinkDays.key, whole('signLinkDays')],
      [P.ownerAgreementText.key, text(f, 'ownerAgreementText').replace(/\r\n/g, '\n')],
      [P.iabsUrl.key, text(f, 'iabsUrl')],
      [P.payInstructions.key, text(f, 'payInstructions').replace(/\r\n/g, '\n')],
      [P.reserveRefundNote.key, text(f, 'reserveRefundNote')],
      [P.signedNextSteps.key, f.get('signedNextSteps') === 'on'],
      [P.lateFeeAuto.key, f.get('lateFeeAuto') === 'on'],
      [P.lateFeeNoticeText.key, text(f, 'lateFeeNoticeText')],
      [P.staffMfaAll.key, f.get('staffMfaAll') === 'on'],
      [P.depositWorkingDays.key, whole('depositWorkingDays')],
      [P.complianceDueDays.key, whole('complianceDueDays')],
      [P.complianceSecondPerson.key, f.get('complianceSecondPerson') === 'on'],
      [P.statementDueDay.key, whole('statementDueDay')],
      [P.servicingCostMinor.key, cents(f, 'servicingCost')],
      [P.moveInItems.key, text(f, 'moveInItems').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)],
      [P.requireOnboardingApproval.key, f.get('requireOnboardingApproval') === 'on'],
      [P.requireTurnoverApproval.key, f.get('requireTurnoverApproval') === 'on'],
      [P.businessHours.key, { start: whole('hoursStart'), end: whole('hoursEnd') }],
      [P.emergencyAckMinutes.key, whole('emergencyAckMinutes')],
      [P.routineAckBusinessDays.key, whole('routineAckBusinessDays')],
      [P.ownerReplyHours.key, whole('ownerReplyHours')],
      [P.vendorReplyHours.key, whole('vendorReplyHours')],
      [P.decisionDays.key, whole('decisionDays')],
      [P.refundFeeWhenDeclined.key, f.get('refundFeeWhenDeclined') === 'on'],
      [P.feeRefundDays.key, whole('feeRefundDays')],
      [P.accommodationDays.key, whole('accommodationDays')],
      [P.disputeDays.key, whole('disputeDays')],
      [P.complaintDays.key, whole('complaintDays')],
    ];
    // Check every value before saving any, so a mistake changes nothing.
    for (const [key, value] of values) {
      const check = propertySettings.checkChange({ key, value, level: 'workspace', role: ctx.role });
      if (!check.ok) throw new ActionError(`${propertySettings.get(key)!.label}: ${check.message}`);
    }
    for (const [key, value] of values) await setPropertySetting(db, ctx.tenant.id, ctx.actor, key, value);
    return 'Settings saved';
  });
}

/** A balance, which may be zero or negative. */
function balance(f: FormData, k: string): number {
  const v = text(f, k).replaceAll(',', '').replace(/^\$/, '');
  if (!/^-?\d{1,10}(\.\d{1,2})?$/.test(v)) throw new ActionError('Enter the balance like 2300.00.');
  return parseMajor(v, 'USD').amount;
}

export async function importStatementAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const csv = String(f.get('csv') ?? '');
    if (csv.length > 200_000) throw new ActionError('That statement is too large.');
    const r = await importBankStatement(db, ctx.tenant.id, ctx.actor, { period: text(f, 'period'), opening: balance(f, 'opening'), closing: balance(f, 'closing'), csv });
    return `Imported. ${r.matched} line(s) matched by themselves.`;
  });
}

export async function matchAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const cash = f.getAll('cash').map((v) => {
      const [entryId, lineNo] = String(v).split(':');
      return { entryId: z.uuid().parse(entryId), lineNo: z.coerce.number().int().parse(lineNo) };
    });
    await matchByHand(db, ctx.tenant.id, ctx.actor, uuid(f, 'bankLineId'), cash);
    return 'Matched';
  });
}

export async function prepareReconciliationAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    await prepareReconciliation(db, ctx.tenant.id, ctx.actor, uuid(f, 'statementId'));
    return 'Prepared. A second person approves it.';
  });
}

export async function approveReconciliationAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    await approveReconciliation(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    return 'Month approved and closed';
  });
}

export async function issueStatementsAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const n = await issueOwnerStatements(db, ctx.tenant.id, ctx.actor, text(f, 'period'));
    return n ? `${n} statement(s) issued` : 'Statements were already issued';
  });
}

export async function lateFeesAction(slug: string, _: unknown, _f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const n = await chargeLateFees(db, ctx.tenant.id, ctx.actor);
    return n ? `${n} late fee(s) charged` : 'No late fees due (check the amount in Property settings)';
  });
}

export async function minimumFeesAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const r = await chargeMinimumFees(db, ctx.tenant.id, ctx.actor, text(f, 'period'));
    return r.chargedMinor ? 'Minimum fees charged' : 'Nothing to top up for that month';
  });
}

export async function moveOutAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await recordMoveOut(db, ctx.tenant.id, ctx.actor, { leaseId: uuid(f, 'leaseId'), surrenderedOn: text(f, 'surrenderedOn'), forwardingAddress: text(f, 'forwardingAddress') });
    return 'Move-out recorded';
  });
}

export async function prepareDepositAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const deductions = String(f.get('deductions') ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line) => {
      const m = /^\$?(\d{1,9}(?:\.\d{1,2})?)\s*,\s*(.+)$/.exec(line);
      if (!m) throw new ActionError('Write each deduction as: 300.00, Broken window');
      return { amountMinor: parseMajor(m[1]!, 'USD').amount, description: m[2]! };
    });
    await prepareDisposition(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), deductions);
    return 'Prepared. A second person approves it.';
  });
}

export async function approveDepositAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    try {
      await approveDisposition(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    } catch (e) {
      if (/INSUFFICIENT_CLIENT_FUNDS/.test((e as { cause?: Error }).cause?.message ?? '')) throw new ActionError('The deposit has not cleared yet, so it cannot be refunded.');
      throw e;
    }
    return 'Approved. Send the refund and itemisation, then mark it sent.';
  });
}

export async function refundSentAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    await markRefundSent(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    return 'Marked sent';
  });
}

export async function offerRenewalAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await offerRenewal(db, ctx.tenant.id, ctx.actor, {
      leaseId: uuid(f, 'leaseId'), rentMinor: cents(f, 'rent'), startsOn: text(f, 'startsOn') || undefined,
      endsOn: f.get('monthly') === 'on' ? null : text(f, 'endsOn') || null, note: text(f, 'note') || undefined,
    });
    return "Renewal offered. Record the tenant's answer here.";
  });
}

export async function decideRenewalAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const decision = z.enum(['accepted', 'declined', 'withdrawn']).parse(text(f, 'decision'));
    await decideRenewal(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), decision);
    return { accepted: 'Renewal accepted; the new rent starts with the new term', declined: 'Recorded as declined', withdrawn: 'Offer withdrawn' }[decision];
  });
}

export async function addOwnerFeeAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    await addOwnerFee(db, ctx.tenant.id, ctx.actor, { propertyId: uuid(f, 'propertyId'), description: text(f, 'description'), amountMinor: cents(f, 'amount') });
    return "Fee added. It is taken from the owner's cleared money as soon as there is some.";
  });
}

export async function waiveOwnerFeeAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    await waiveOwnerFee(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'reason'));
    return 'Fee waived';
  });
}

export async function collectOwnerFeesAction(slug: string, _: unknown, _f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const n = await collectOwnerFees(db, ctx.tenant.id, ctx.actor);
    return n ? "Fees taken from owners' cleared money" : 'Nothing could be taken yet: owners have no cleared money';
  });
}

const checked = (f: FormData, k: string) => f.get(k) === 'on';

export async function uploadDocumentAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const file = await readUpload(f.get('file'));
    if (!file) throw new ActionError('Choose a file.');
    // The subject arrives as "type:id" from one list, or as two hidden fields.
    const [type, id] = text(f, 'subject') ? text(f, 'subject').split(':') : [text(f, 'subjectType'), text(f, 'subjectId')];
    await uploadDocument(db, ctx.tenant.id, ctx.actor, {
      subjectType: z.enum(DOCUMENT_SUBJECTS).parse(type), subjectId: z.uuid().parse(id), kind: z.enum(DOCUMENT_KINDS).parse(text(f, 'kind') || 'other'),
      title: text(f, 'title') || undefined, shareOwner: checked(f, 'shareOwner'), shareTenant: checked(f, 'shareTenant'),
    }, file);
    return 'Uploaded';
  });
}

export async function updateDocumentAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await updateDocument(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), {
      title: text(f, 'title'), kind: z.enum(DOCUMENT_KINDS).parse(text(f, 'kind')), shareOwner: checked(f, 'shareOwner'), shareTenant: checked(f, 'shareTenant'),
    });
    return 'Saved';
  });
}

export async function removeDocumentAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await removeDocument(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    return 'Removed';
  });
}

export async function saveVendorAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    let partyId = text(f, 'partyId');
    if (!partyId) {
      const company = text(f, 'company');
      const [firstName, ...rest] = text(f, 'name').split(/\s+/);
      const person = await createCustomer(db, ctx.tenant.id, ctx.actor, customerSchema.parse({
        kind: company ? 'organization' : 'individual', companyName: company || undefined, firstName: firstName || undefined, lastName: rest.join(' ') || undefined,
        email: text(f, 'email') || undefined, phone: text(f, 'phone') || undefined, address: { country: 'US' }, tags: ['Vendor'],
      }));
      partyId = person.id;
    }
    await saveVendor(db, ctx.tenant.id, ctx.actor, {
      partyId, trade: text(f, 'trade'), licenseNumber: text(f, 'licenseNumber'), insuranceExpiresOn: text(f, 'insuranceExpiresOn'),
      w9Status: z.enum(W9_STATUSES).parse(text(f, 'w9Status') || 'missing'), taxIdLast4: text(f, 'taxIdLast4'),
      gets1099: checked(f, 'gets1099'), notes: text(f, 'notes'), active: text(f, 'partyId') ? checked(f, 'active') : true,
    });
    return text(f, 'partyId') ? 'Vendor saved' : 'Vendor added';
  });
}

const optionalCents = (f: FormData, k: string) => (text(f, k) ? cents(f, k) : null);

export async function createWorkOrderAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const wo = await createWorkOrder(db, ctx.tenant.id, ctx.actor, {
      propertyId: uuid(f, 'propertyId'), title: text(f, 'title'), description: text(f, 'description'),
      category: z.enum(WO_CATEGORIES).parse(text(f, 'category') || 'general'), priority: z.enum(WO_PRIORITIES).parse(text(f, 'priority') || 'normal'),
      estimateMinor: optionalCents(f, 'estimate'), entryNote: text(f, 'entryNote'),
    });
    return `Work order ${wo.number} created`;
  });
}

export async function setEstimateAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const levels = await setEstimate(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), cents(f, 'estimate'));
    return levels.length ? `Estimate saved. Waiting for ${levels.map((l) => (l === 'owner' ? 'the owner' : 'a second team member')).join(' and ')}.` : 'Estimate saved. No approval needed.';
  });
}

export async function assignVendorAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await assignVendor(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { vendorPartyId: uuid(f, 'vendorPartyId'), scheduledOn: text(f, 'scheduledOn') || null });
    return 'Sent to the vendor. You can copy their job link from this page.';
  });
}

export async function scheduleWorkOrderAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await scheduleWorkOrder(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'scheduledOn'));
    return 'Scheduled';
  });
}

/** The office checks a request: urgent or not, and the cost if known. The cost sets the path. */
export async function assessWorkOrderAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const urgent = text(f, 'urgent');
    if (urgent !== 'yes' && urgent !== 'no') throw new ActionError('Choose: is it urgent?');
    const r = await assessWorkOrder(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { urgent: urgent === 'yes', estimateMinor: optionalCents(f, 'estimate') });
    if (r.cost === null) return 'Checked. Now send it to a vendor for a price.';
    return r.asked.length ? `Checked. Waiting for ${r.asked.map((l) => (l === 'owner' ? 'the owner' : 'a second team member')).join(' and ')} to approve.` : 'Checked. Within the limit: send it to a vendor. The owner was emailed.';
  });
}

export async function completeWorkOrderAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const photos = (await Promise.all(f.getAll('photos').map(readUpload))).filter((x) => x !== null);
    await completeWorkOrder(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'note'), { photos, noPhotoReason: text(f, 'noPhoto') });
    return 'Marked done. The tenant and the owner were told.';
  });
}

export async function cancelWorkOrderAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await cancelWorkOrder(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'reason'));
    return 'Cancelled';
  });
}

export async function workOrderNoteAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await addWorkOrderNote(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'body'), checked(f, 'tenant'));
    return 'Note added';
  });
}

export async function staffApprovalAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    const decision = text(f, 'decision');
    await decideStaffApproval(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { decision, note: text(f, 'note') });
    return decision === 'approved' ? 'Approved' : 'Declined';
  });
}

export async function recordOwnerApprovalAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const decision = text(f, 'decision');
    await recordOwnerApproval(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { decision, note: text(f, 'note') });
    return decision === 'approved' ? "Owner's approval recorded" : "Owner's refusal recorded";
  });
}

export async function addBillAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const [kind, id] = text(f, 'for').split(':');
    await addBill(db, ctx.tenant.id, ctx.actor, {
      vendorPartyId: uuid(f, 'vendorPartyId'), propertyId: kind === 'property' ? z.uuid().parse(id) : null, workOrderId: kind === 'job' ? z.uuid().parse(id) : (text(f, 'workOrderId') || null),
      invoiceNumber: text(f, 'invoiceNumber'), billDate: text(f, 'billDate') || undefined, dueOn: text(f, 'dueOn') || null, amountMinor: cents(f, 'amount'), description: text(f, 'description'),
    }, await readUpload(f.get('file')));
    return 'Bill entered';
  });
}

export async function acceptBillAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => { await acceptBill(db, ctx.tenant.id, ctx.actor, uuid(f, 'id')); return 'Bill accepted'; });
}

export async function voidBillAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => { await voidBill(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'reason')); return 'Bill voided'; });
}

export async function prepareVendorPaymentsAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const r = await prepareVendorPayments(db, ctx.tenant.id, ctx.actor);
    if (!r.count) return r.skipped.length ? `Nothing can be paid yet: ${r.skipped.map((s) => `${s.vendor} (${s.reason})`).join('; ')}` : 'No bills to pay';
    return `Prepared ${r.count} payment${r.count === 1 ? '' : 's'}. A second person approves.${r.skipped.length ? ` ${r.skipped.length} bill(s) waiting: ${r.skipped.map((s) => s.reason).join('; ')}` : ''}`;
  });
}

export async function approveVendorPaymentsAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => { await approveVendorPayments(db, ctx.tenant.id, ctx.actor, uuid(f, 'id')); return 'Approved. Write the checks or send the transfers, then mark them sent.'; });
}

export async function voidVendorPaymentsAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => { await voidVendorPayments(db, ctx.tenant.id, ctx.actor, uuid(f, 'id')); return 'Batch voided'; });
}

export async function markVendorPaymentsSentAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const refs: Record<string, string> = {};
    for (const [k, v] of f.entries()) if (k.startsWith('ref:') && typeof v === 'string') refs[k.slice(4)] = v;
    await markVendorPaymentsSent(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), refs);
    return 'Marked sent';
  });
}

export async function requestContributionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    await requestOwnerContribution(db, ctx.tenant.id, ctx.actor, {
      propertyId: uuid(f, 'propertyId'), ownerPartyId: text(f, 'ownerPartyId') || null, amountMinor: cents(f, 'amount'), reason: text(f, 'reason'), workOrderId: text(f, 'workOrderId') || null, isReserve: f.get('isReserve') === 'on',
    });
    return 'Sent. The owner has a link to pay it.';
  });
}

/** The home was not rented: the reserve goes back with the next owner payout, which a second person approves. */
export async function returnReserveAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const r = await returnOwnerReserve(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    return `${r.amount} for ${r.property} goes back to the owner in the next owner payout.`;
  });
}

export async function recordContributionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const r = await recordOwnerContribution(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { amountMinor: cents(f, 'amount'), method: text(f, 'method') });
    return r.rest ? 'Recorded. It was less than asked, so the owner was asked for the rest.' : 'Money from the owner recorded';
  });
}

export async function clearContributionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => { await clearOwnerContribution(db, ctx.tenant.id, ctx.actor, uuid(f, 'id')); return 'Marked cleared'; });
}

export async function cancelContributionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => { await cancelOwnerContribution(db, ctx.tenant.id, ctx.actor, uuid(f, 'id')); return 'Request cancelled'; });
}

// --- online payments (Phase C) ---------------------------------------------------------------------

/** Connect the test processor (or give it a fresh secret). Real processors are connected here later. */
export async function connectTestGatewayAction(slug: string, _: unknown, f: FormData) {
  void f;
  return act(slug, 'settings.manage', async (ctx) => {
    await connectTestGateway(db, ctx.tenant.id, ctx.actor);
    return 'Test processor connected. It moves no money: use it to try online payments and autopay.';
  });
}

/** Check the saved Stripe keys with Stripe itself, then switch online payments on. */
export async function connectStripeGatewayAction(slug: string, _: unknown, f: FormData) {
  void f;
  return act(slug, 'settings.manage', async (ctx) => {
    const r = await connectStripeGateway(db, ctx.tenant.id, ctx.actor);
    return `Connected to Stripe${r.account ? ` (${r.account})` : ''} in ${r.mode === 'sandbox' ? 'testing' : 'live'} mode. Tenants can now pay by bank transfer.`;
  });
}

export async function gatewayEnabledAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'settings.manage', async (ctx) => {
    const on = text(f, 'on') === 'true';
    await setGatewayEnabled(db, ctx.tenant.id, ctx.actor, on);
    return on ? 'Online payments are on.' : 'Online payments are off. Payments already on their way still arrive.';
  });
}

/** Test processor only: pretend the bank settled or bounced a payment. */
export async function testBankEventAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const outcome = z.enum(['settled', 'returned']).parse(text(f, 'outcome'));
    await testBankEvent(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), outcome);
    return outcome === 'settled' ? 'Marked as settled by the bank (test).' : 'Marked as bounced (test). The bounced-payment rules ran.';
  });
}

export async function resumeAutopayAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    await resumeAutopay(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    return 'Autopay is back on.';
  });
}

export async function cancelAutopayAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    await cancelAutopay(db, ctx.tenant.id, { actor: ctx.actor }, uuid(f, 'id'));
    return 'Autopay cancelled. The tenant was not charged.';
  });
}

export async function certifiedFundsAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const on = text(f, 'on') === 'true';
    await setCertifiedFunds(db, ctx.tenant.id, ctx.actor, uuid(f, 'leaseId'), on);
    return on ? 'This tenant now pays by certified funds only.' : 'Personal checks and online payments are accepted again.';
  });
}

// --- 1099s (Phase D) ---------------------------------------------------------------------------------

export async function saveTaxProfileAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    await saveTaxProfile(db, ctx.tenant.id, ctx.actor, {
      partyId: uuid(f, 'partyId'), legalName: text(f, 'legalName'), tinType: z.enum(['ssn', 'ein']).parse(text(f, 'tinType')), tin: text(f, 'tin'), w9ReceivedOn: text(f, 'w9ReceivedOn') || null,
    });
    return 'W-9 details saved.';
  });
}

export async function mark1099FiledAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    await mark1099Filed(db, ctx.tenant.id, ctx.actor, { year: Number(text(f, 'year')), form: text(f, 'form'), partyId: uuid(f, 'partyId'), ref: text(f, 'ref') || null });
    return 'Marked as filed.';
  });
}

// --- leasing (Phase E) -------------------------------------------------------------------------------

/** A number typed by a person, or null when empty. */
const optNum = (f: FormData, k: string) => {
  const v = text(f, k);
  if (!v) return null;
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(v)) throw new ActionError('Enter a number.');
  return Number(v);
};

export async function saveListingAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await saveListing(db, ctx.tenant.id, ctx.actor, {
      id: text(f, 'id') || null, unitId: uuid(f, 'unitId'), headline: text(f, 'headline'), description: text(f, 'description') || null,
      rentMinor: cents(f, 'rent'), depositMinor: text(f, 'deposit') ? cents(f, 'deposit') : 0, applicationFeeMinor: text(f, 'fee') ? cents(f, 'fee') : null,
      availableOn: text(f, 'availableOn') || null, beds: optNum(f, 'beds'), baths: optNum(f, 'baths'), sqft: optNum(f, 'sqft'), pets: text(f, 'pets') || null,
    });
    return 'Listing saved.';
  });
}

export async function listingStatusAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const status = z.enum(['draft', 'published', 'closed']).parse(text(f, 'status'));
    await setListingStatus(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), status);
    return status === 'published' ? 'Listing is live on your rentals page.' : status === 'closed' ? 'Listing closed.' : 'Listing taken down.';
  });
}

export async function listingPhotoAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const file = await readUpload(f.get('file'));
    if (!file) throw new ActionError('Choose a photo.');
    await addListingPhoto(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), file);
    return 'Photo added.';
  });
}

export async function removeListingPhotoAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await removeListingPhoto(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), uuid(f, 'fileId'));
    return 'Photo removed.';
  });
}

export async function saveDisclosureAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'settings.manage', async (ctx) => {
    await saveDisclosure(db, ctx.tenant.id, ctx.actor, {
      id: text(f, 'id') || null, stage: z.enum(['application', 'lease']).parse(text(f, 'stage')), title: text(f, 'title'), body: text(f, 'body'), active: f.get('active') === 'on',
    });
    return 'Disclosure saved. New applicants and signers see this version.';
  });
}

export async function applicationFeeAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const status = z.enum(['paid', 'waived', 'due']).parse(text(f, 'status'));
    await setApplicationFee(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), status);
    return status === 'paid' ? 'Fee marked paid.' : status === 'due' ? 'Undone. The fee is owed again.' : 'Fee waived.';
  });
}

export async function runScreeningAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const r = await runScreening(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    return `Screening done: ${r.recommendation === 'accept' ? 'recommended' : r.recommendation === 'conditional' ? 'recommended with conditions' : 'not recommended'}.`;
  });
}

export async function decideApplicationAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const decision = z.enum(['approved', 'denied']).parse(text(f, 'decision'));
    const r = await decideApplication(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { decision, reason: text(f, 'reason') || null });
    return decision === 'approved' ? 'Approved. The applicant was told.' : r.adverseAction ? 'Declined. The applicant was sent the adverse action notice.' : 'Declined. The applicant was told.';
  });
}

export async function withdrawApplicationAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await withdrawApplication(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    return 'Application withdrawn.';
  });
}

export async function leaseFromApplicationAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await leaseFromApplication(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), {
      startsOn: text(f, 'startsOn'), termEndsOn: text(f, 'termEndsOn') || null, rentMinor: cents(f, 'rent'), depositMinor: text(f, 'deposit') ? cents(f, 'deposit') : 0,
    });
    return 'Lease created. Upload the lease document and send it to sign.';
  });
}

export async function sendForSignatureAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await sendForSignature(db, ctx.tenant.id, ctx.actor, uuid(f, 'leaseId'), uuid(f, 'documentId'));
    return 'Sent. The tenant has an email with the signing link.';
  });
}

export async function paperSignatureAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await recordPaperSignature(db, ctx.tenant.id, ctx.actor, uuid(f, 'leaseId'), uuid(f, 'documentId'), text(f, 'note'));
    return 'Recorded as signed on paper.';
  });
}

export async function moveInItemAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const done = text(f, 'done') === 'true';
    await tickMoveInItem(db, ctx.tenant.id, ctx.actor, uuid(f, 'leaseId'), text(f, 'key'), done, text(f, 'note') || null);
    return done ? 'Ticked.' : 'Unticked.';
  });
}

export async function completeMoveInAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await completeMoveIn(db, ctx.tenant.id, ctx.actor, uuid(f, 'leaseId'));
    return 'Move-in complete. Welcome home to your tenant.';
  });
}

// --- admin (Phase F) ---------------------------------------------------------------------------------

export async function feeTermsAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const mode = z.enum(FEE_MODES).parse(text(f, 'mode'));
    await setFeeTerms(db, ctx.tenant.id, ctx.actor, uuid(f, 'propertyId'), {
      mode, bp: mode === 'flat' ? 0 : basisPoints(f, 'percent'), flatMinor: mode === 'percent' ? 0 : cents(f, 'flat'),
    });
    return 'Fee changed. It applies to rent due from today.';
  });
}

export async function saveCustomFieldAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'settings.manage', async (ctx) => {
    await saveCustomField(db, ctx.tenant.id, ctx.actor, {
      id: text(f, 'id') || null, entity: z.enum(CUSTOM_ENTITIES).parse(text(f, 'entity')), label: text(f, 'label'),
      kind: z.enum(CUSTOM_KINDS).parse(text(f, 'kind') || 'text'), choices: text(f, 'choices').split(',').map((c) => c.trim()).filter(Boolean),
      active: text(f, 'id') ? f.get('active') === 'on' : true,
    });
    return 'Field saved.';
  });
}

export async function saveCustomValuesAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const values: Record<string, string> = {};
    for (const [k, v] of f.entries()) if (k.startsWith('cf_')) values[k.slice(3)] = String(v);
    await saveCustomValues(db, ctx.tenant.id, ctx.actor, z.enum(CUSTOM_ENTITIES).parse(text(f, 'entity')), uuid(f, 'entityId'), values);
    return 'Details saved.';
  });
}

export async function bookLockAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'settings.manage', async (ctx) => {
    const day = text(f, 'lockedThrough') || null;
    await setBookLock(db, ctx.tenant.id, ctx.actor, day);
    return day ? `Books locked through ${day}.` : 'Books unlocked.';
  });
}

export async function renewalAssigneeAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const who = text(f, 'userId') || null;
    await setRenewalAssignee(db, ctx.tenant.id, ctx.actor, uuid(f, 'leaseId'), who);
    return who ? 'Assigned.' : 'Unassigned.';
  });
}

export async function checkImportAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async () => {
    const checks = checkImport(text(f, 'csv'));
    const bad = checks.filter((c) => c.errors.length);
    if (!bad.length) return `All ${checks.length} lines look right. Press Import to add them.`;
    throw new ActionError(`${checks.length - bad.length} of ${checks.length} lines are ready. Fix these first or they will be skipped: ${bad.slice(0, 50).map((b) => `line ${b.line}: ${b.errors.join(', ')}`).join('; ')}${bad.length > 50 ? `; and ${bad.length - 50} more lines` : ''}`);
  });
}

export async function runImportAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const r = await runImport(db, ctx.tenant.id, ctx.actor, text(f, 'csv'));
    return `Added ${r.created} of ${r.rows} properties.${r.skipped.length ? ` Skipped ${r.skipped.length}: see the list below.` : ''}`;
  });
}

// --- connections to outside services ----------------------------------------------------------------

export async function saveConnectionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'settings.manage', async (ctx) => {
    const provider = providerById(text(f, 'provider'));
    if (!provider) throw new ActionError('Choose a provider from the list.');
    const fields = Object.fromEntries(provider.fields.map((x) => [x.key, text(f, x.key)]));
    await saveConnection(db, ctx.tenant.id, ctx.actor, { kind: provider.kind, provider: provider.id, mode: z.enum(['sandbox', 'live']).parse(text(f, 'mode') || 'sandbox'), fields });
    return `${provider.name} keys saved. They are locked away and never shown again.`;
  });
}

export async function removeConnectionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'settings.manage', async (ctx) => {
    await removeConnection(db, ctx.tenant.id, ctx.actor, z.enum(CONNECTION_KINDS).parse(text(f, 'kind')));
    return 'Connection removed. The do-it-yourself way keeps working.';
  });
}

export async function recordScreeningAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const score = text(f, 'creditScore');
    if (score && !/^\d{3}$/.test(score)) throw new ActionError('Enter the credit score as a 3-digit number, or leave it empty.');
    const evictions = text(f, 'evictions') || '0';
    if (!/^\d{1,2}$/.test(evictions)) throw new ActionError('Enter the number of evictions.');
    const file = await readUpload(f.get('report'));
    const r = await recordScreeningResult(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), {
      company: text(f, 'company'), address: text(f, 'address'), phone: text(f, 'phone'),
      recommendation: z.enum(['accept', 'conditional', 'decline']).parse(text(f, 'recommendation')),
      creditScore: score ? Number(score) : null, evictions: Number(evictions), criminal: text(f, 'criminal') || undefined, notes: text(f, 'notes') || undefined,
    }, file);
    return `Result saved: ${r.recommendation === 'accept' ? 'recommended' : r.recommendation === 'conditional' ? 'recommended with conditions' : 'not recommended'}.`;
  });
}

// --- running the business: deposits, owner leads, compliance ----------------------------------------

export async function recordDepositAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const n = await recordDeposit(db, ctx.tenant.id, ctx.actor, { receiptIds: f.getAll('receipt').map(String), depositedOn: text(f, 'depositedOn'), note: text(f, 'note') || undefined });
    return `Deposit recorded for ${n} payment${n === 1 ? '' : 's'}.`;
  });
}

export async function depositExceptionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    await setDepositException(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'exception'));
    return 'Written exception recorded.';
  });
}



export async function createOwnerLeadAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const homes = text(f, 'homes') || '1';
    if (!/^\d{1,3}$/.test(homes)) throw new ActionError('Enter the number of homes.');
    await createOwnerLead(db, ctx.tenant.id, ctx.actor, {
      name: text(f, 'name'), email: text(f, 'email'), phone: text(f, 'phone') || undefined, propertyAddress: text(f, 'propertyAddress') || undefined, homes: Number(homes),
      source: z.enum(LEAD_SOURCES).parse(text(f, 'source') || 'other'), referredBy: text(f, 'referredBy') || undefined, rentEstimateMinor: optionalCents(f, 'rentEstimate'), notes: text(f, 'notes') || undefined,
      setup: { city: text(f, 'city'), region: text(f, 'region'), use: text(f, 'use') === 'commercial' ? 'commercial' : 'residential' },
      beds: text(f, 'beds') ? Number(text(f, 'beds')) : null, baths: text(f, 'baths') ? Number(text(f, 'baths')) : null, sqft: text(f, 'sqft') ? Number(text(f, 'sqft').replaceAll(',', '')) : null,
    });
    return 'Lead added.';
  });
}

export async function moveOwnerLeadAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const stage = z.enum(LEAD_STAGES).parse(text(f, 'stage'));
    if (stage === 'signed') {
      const { propertyId } = await markOwnerLeadSigned(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
      return propertyId ? 'Agreement signed. The home is under Properties and the next steps have started.' : 'Agreement signed. The owner is on file: add their home under Properties.';
    }
    await moveOwnerLead(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { stage, lostReason: text(f, 'lostReason') || undefined, rentEstimateMinor: optionalCents(f, 'rentEstimate') });
    return stage === 'lost' ? 'Marked lost.' : 'Lead moved on.';
  });
}

export async function ownerLeadNotesAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await updateOwnerLeadNotes(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'notes'));
    return 'Notes saved.';
  });
}

export async function referralAskedAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await markReferralAsked(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    return 'Noted: referral asked.';
  });
}

export async function addComplianceReviewAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await addComplianceReview(db, ctx.tenant.id, ctx.actor, { kind: z.enum(['renewal', 'complaint', 'other']).parse(text(f, 'kind')), title: text(f, 'title'), dueOn: text(f, 'dueOn'), notes: text(f, 'notes') || undefined });
    return 'Added to the calendar.';
  });
}

export async function prepareComplianceReviewAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await prepareComplianceReview(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), {
      done: f.getAll('done').map((x) => Number(x)), findings: text(f, 'findings') || undefined, correctiveAction: text(f, 'correctiveAction') || undefined, correctiveDueOn: text(f, 'correctiveDueOn') || undefined,
    });
    return 'Review prepared. The broker can approve it now.';
  });
}

export async function approveComplianceReviewAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    await approveComplianceReview(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    return 'Review approved.';
  });
}

export async function correctedAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await markCorrected(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'correctedOn'));
    return 'Correction marked finished.';
  });
}

import type { ReactNode } from 'react';
import { PROPERTY_MESSAGES as MESSAGE_TYPES, PROPERTY_MESSAGE_TYPES } from '@rental/property';
import { P, PAYMENT_METHODS, REQUIRED_NOTICES } from '@rental/property';
import { bookLock, CUSTOM_ENTITIES, listCustomFields, workspaceSettings } from '@rental/property/server';
import { Card, CardHeader, PageTitle, Pill } from '@rental/ui';
import { bookLockAction, saveCustomFieldAction, saveSettingsAction } from '@/server/actions/property';
import Link from 'next/link';
import { Panel } from '../panel';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Choose, Page, Text, dollars } from '../ui';

export const metadata = { title: 'Property settings' };

const KIND = { text: 'Text', number: 'Number', date: 'Date', yes_no: 'Yes or no', choice: 'Pick from a list' } as const;
const ENTITY = { property: 'Properties', lease: 'Leases', owner: 'Owners', tenant: 'Tenants', vendor: 'Vendors' } as const;
const METHOD = { ach: 'Online bank transfer (processor)', card: 'Card (processor)', check: 'Check', money_order: 'Money order', cashiers_check: "Cashier's check", transfer_in: 'Bank transfer' } as const;

function Check({ name, label, hint, on }: { name: string; label: string; hint?: string; on: boolean }) {
  return (
    <label className="flex items-start gap-2 text-sm sm:col-span-2">
      <input type="checkbox" name={name} defaultChecked={on} className="mt-1" />
      <span>{label}{hint && <span className="block text-xs text-fg-3">{hint}</span>}</span>
    </label>
  );
}

function Section({ title, sub, id, children }: { title: string; sub: string; id?: string; children: ReactNode }) {
  return (
    <Card className="w-full scroll-mt-20 p-5" id={id}>
      <CardHeader title={title} sub={sub} />
      <div className="stack mt-4 grid gap-4 sm:grid-cols-2">{children}</div>
    </Card>
  );
}

export default async function PropertySettingsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'settings.manage');
  const [s, lock, fields] = await Promise.all([workspaceSettings(db, ctx.tenant.id), bookLock(db, ctx.tenant.id), listCustomFields(db, ctx.tenant.id)]);
  const num = (key: string) => s[key] as number;
  const methods = s[P.paymentMethods.key] as string[];

  return (
    <Page>
      <PageTitle title="Property settings" sub="Your business rules. A second approver for money going out and the no-overdraft rule are always on." />
      <p className="text-sm">Online payments, tenant screening and 1099 e-filing services: <Link href={`/${slug}/connections`} className="font-semibold text-accent-text hover:underline" data-testid="connections-link">Connections</Link></p>
      <p className="text-sm">Who works in this workspace and what each person can do: <Link href={`/${slug}/settings/team`} className="font-semibold text-accent-text hover:underline" data-testid="team-link">Team</Link></p>
      <ActionForm action={saveSettingsAction.bind(null, slug)} submit="Save settings" className="flex flex-col items-start gap-5" testId="settings-form">
        <Section title="Collecting rent" sub="How tenants may pay and what a payment pays first.">
          <fieldset className="flex flex-col gap-2 sm:col-span-2">
            <legend className="mb-1 text-[13px] font-semibold">Payment methods you accept</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {PAYMENT_METHODS.map((m) => (
                <label key={m} className="flex items-center gap-2 text-sm"><input type="checkbox" name="methods" value={m} defaultChecked={methods.includes(m)} /> {METHOD[m]}</label>
              ))}
            </div>
          </fieldset>
          <Choose label="A payment pays first" name="first" defaultValue={(s[P.allocationOrder.key] as string[])[0]}>
            <option value="deposit">The security deposit</option><option value="rent">Rent</option>
          </Choose>
          <Text label="Days a check takes to clear" name="clearingDays" inputMode="numeric" defaultValue={num(P.clearingDays.key)} hint="When to look at money still on hold" />
        </Section>

        <Section title="Billing rent" sub="Rent bills are made for you each month from each lease's current rent.">
          <Check name="autoBill" label="Bill rent automatically" hint="Off means you bill each month by hand on the Rent page." on={s[P.autoBillRent.key] as boolean} />
          <Text label="Rent is due on day" name="rentDueDay" inputMode="numeric" hint="1 to 28" defaultValue={num(P.rentDueDay.key)} />
          <Text label="Bill this many days early" name="billDaysAhead" inputMode="numeric" hint="So tenants see the bill before it is due" defaultValue={num(P.billDaysAhead.key)} />
        </Section>

        <Section title="Leasing fees" sub="Charged to the owner and taken from their cleared money in trust.">
          <Choose label="Placement fee is" name="placementMode" defaultValue={s[P.placementFeeMode.key] as string}>
            <option value="percent">A share of the first month's rent</option><option value="flat">A flat amount</option>
          </Choose>
          <Text label="Placement fee, % of a month's rent" name="placementPct" inputMode="decimal" hint="50 means half a month" defaultValue={num(P.placementFeeBp.key) / 100} />
          <Text label="Placement fee, flat $" name="placementFlat" inputMode="decimal" hint="Used when the fee is flat" defaultValue={num(P.placementFeeMinor.key) / 100} />
          <Text label="Renewal fee $" name="renewalFee" inputMode="decimal" hint="0 means none" defaultValue={num(P.renewalFeeMinor.key) / 100} />
        </Section>

        <Section title="Renewals" sub="When leases show up for renewal, and how long an offer stays open.">
          <Text label="List leases ending within (days)" name="renewalNotice" inputMode="numeric" hint="15 to 180" defaultValue={num(P.renewalNoticeDays.key)} />
          <Text label="An offer stays open (days)" name="offerDays" inputMode="numeric" defaultValue={num(P.renewalOfferDays.key)} />
        </Section>

        <Section id="signing-up-owners" title="Signing up owners" sub="The proposal link an owner signs from, and what happens when they do.">
          <Text label="Link to your IABS notice" name="iabsUrl" type="url" required={false} placeholder="https://" hint="Goes out with every proposal and is recorded as given" defaultValue={s[P.iabsUrl.key] as string} />
          <Text label="Refund promise for the repair reserve" name="reserveRefundNote" required={false} maxLength={300} hint="Shown on the proposal, the payment page and the emails" defaultValue={s[P.reserveRefundNote.key] as string} />
          <Check name="signedNextSteps" label="Do the next steps when an owner signs" hint="Starts onboarding, asks for the repair reserve and emails their owner login." on={s[P.signedNextSteps.key] as boolean} />
          <label className="flex flex-col gap-1 text-sm font-semibold sm:col-span-2">How owners pay you by check or bank transfer
            <textarea name="payInstructions" rows={4} maxLength={1000} defaultValue={s[P.payInstructions.key] as string} placeholder={'Make checks out to: …\nMail to: …\nBank transfer: bank, routing and account number, reference'} className="rounded-lg border border-subtle bg-surface px-3 py-2 font-normal" />
            <span className="text-xs font-normal text-fg-3">Shown to owners on the payment page when online payment is off. A proposal cannot be sent without online payment or these details.</span>
          </label>
          <label className="flex flex-col gap-1 text-sm font-semibold sm:col-span-2">Management agreement wording
            <textarea name="ownerAgreementText" rows={10} maxLength={30000} required defaultValue={s[P.ownerAgreementText.key] as string} className="rounded-lg border border-subtle bg-surface px-3 py-2 font-normal" />
            <span className="text-xs font-normal text-fg-3">Shown after the rent and fees. The starting wording is a placeholder: proposals cannot be sent until you replace it with wording your Texas lawyer approved.</span>
          </label>
        </Section>

        <Section title="Late fees" sub="Off while the amount is 0. The legal limits here are placeholders: confirm them with counsel.">
          <Text label="Late fee $" name="lateFee" inputMode="decimal" hint="0 means no late fee" defaultValue={num(P.lateFeeMinor.key) / 100} />
          <Text label="Grace days" name="graceDays" inputMode="numeric" hint="Full days after the due date, at least 2" defaultValue={num(P.lateFeeGraceDays.key)} />
          <Text label="Largest late fee, % of rent" name="lateFeeMax" inputMode="decimal" defaultValue={num(P.lateFeeMaxBp.key) / 100} />
          <Text label="Your share of late fees %" name="lateFeeShare" inputMode="decimal" hint="The rest goes to the owner" defaultValue={num(P.lateFeeCompanyBp.key) / 100} />
          <Check name="lateFeeAuto" label="Charge late fees automatically" hint="Each day, once the grace days have passed. Off means a person presses the button." on={s[P.lateFeeAuto.key] as boolean} />
          <label className="flex flex-col gap-1 text-sm font-semibold sm:col-span-2">Late-fee wording in the rent-late email
            <textarea name="lateFeeNoticeText" rows={3} maxLength={600} defaultValue={s[P.lateFeeNoticeText.key] as string} className="rounded-lg border border-subtle bg-surface px-3 py-2 font-normal" />
            <span className="text-xs font-normal text-fg-3">{'{late_fee}'} and {'{grace_days}'} are filled in. Leave blank to leave it out. Make sure it matches your leases.</span>
          </label>
        </Section>

        <Section title="New properties" sub="Starting values when you add a property. Each property keeps its own after that.">
          <Text label="Management fee %" name="fee" inputMode="decimal" defaultValue={num(P.managementBp.key) / 100} />
          <Text label="Minimum monthly fee $" name="minimumFee" inputMode="decimal" defaultValue={num(P.minimumFeeMinor.key) / 100} />
          <Text label="Repair reserve $" name="reserve" inputMode="decimal" defaultValue={num(P.reserveMinor.key) / 100} />
          <Check name="minimumAuto" label="Charge the minimum fee automatically on the 1st" hint="Off means a person runs it at month end." on={s[P.minimumFeeAuto.key] as boolean} />
        </Section>

        <Section title="Paying owners" sub="When and how owners receive their money.">
          <Text label="Payout day of the month" name="payoutDay" inputMode="numeric" defaultValue={num(P.payoutDay.key)} hint="1 to 28" />
          <Choose label="Owners are paid by" name="payoutMethod" defaultValue={s[P.payoutMethod.key] as string}>
            <option value="bank_transfer">Bank transfer</option><option value="check">Check</option>
          </Choose>
          <Text label="Smallest payout $" name="minimumPayout" inputMode="decimal" defaultValue={num(P.minimumPayoutMinor.key) / 100} hint="Smaller amounts wait for next time" />
          <Text label="Wait after verifying a bank account (hours)" name="coolingOff" inputMode="numeric" defaultValue={num(P.coolingOffHours.key)} hint="At least 24, protects against fraud" />
        </Section>

        <Section title="Notices" sub="Emails (and texts, where set up) sent for you. Each person gets each notice once.">
          <fieldset className="flex flex-col gap-2 sm:col-span-2">
            <legend className="mb-1 text-[13px] font-semibold">Send these</legend>
            {PROPERTY_MESSAGE_TYPES.map((t) => (
              <label key={t} className="flex items-start gap-2 text-sm">
                <input type="checkbox" name="notices" value={t} defaultChecked={!(s[P.noticesOff.key] as string[]).includes(t)} disabled={(REQUIRED_NOTICES as readonly string[]).includes(t)} className="mt-1" />
                <span>{MESSAGE_TYPES[t].label}{(REQUIRED_NOTICES as readonly string[]).includes(t) && <span className="text-xs text-fg-3"> (always sent)</span>}<span className="block text-xs text-fg-3">{MESSAGE_TYPES[t].when}</span></span>
              </label>
            ))}
          </fieldset>
          <Check name="noticeTexts" label="Also send texts for rent reminders, late rent and returned payments" hint="Needs an SMS provider under Settings, Email & SMS, and the person's consent." on={s[P.noticeTexts.key] as boolean} />
          <Text label="Remind tenants this many days before rent is due" name="rentReminderDays" inputMode="numeric" hint="0 means no reminder" defaultValue={num(P.rentReminderDays.key)} />
          <Text label="Alert approvers this many days before a deadline" name="deadlineAlertDays" inputMode="numeric" defaultValue={num(P.deadlineAlertDays.key)} />
        </Section>

        <Section title="Online payments and bounced payments" sub="Connect a processor on Rent → Online payments. Fees charged to tenants and bounced-payment fees must follow Texas law: confirm with counsel.">
          <Check name="onlinePayments" label="Tenants can pay online" on={s[P.onlinePayments.key] as boolean} />
          <Check name="autopayAllowed" label="Tenants can set up autopay" on={s[P.autopayAllowed.key] as boolean} />
          <Choose label="Who pays the online payment fee" name="onlineFeePayer" defaultValue={String(s[P.onlineFeePayer.key])}><option value="company">You (billed to operating)</option><option value="tenant">The tenant (added on top)</option></Choose>
          <Text label="Tenant fee: flat $" name="onlineFeeFlat" inputMode="decimal" hint="Only when the tenant pays" defaultValue={Number(s[P.onlineFeeFlatMinor.key]) / 100} />
          <Text label="Tenant fee: percentage %" name="onlineFeePct" inputMode="decimal" hint="Up to 10%" defaultValue={Number(s[P.onlineFeeBp.key]) / 100} />
          <Text label="Fee for a bounced payment $" name="returnedFee" inputMode="decimal" hint="0 means none" defaultValue={Number(s[P.returnedFeeMinor.key]) / 100} />
          <Text label="Your share of bounced-payment fees %" name="returnedFeeShare" inputMode="decimal" hint="The rest goes to the owner" defaultValue={Number(s[P.returnedFeeCompanyBp.key]) / 100} />
          <Text label="Certified funds only after this many bounces in 12 months" name="certifiedAfter" inputMode="numeric" hint="0 means never" defaultValue={num(P.certifiedAfterReturns.key)} />
        </Section>

        <Section title="Leasing" sub="Applications, screening, signing and move-in. Edit the disclosures on the Leasing page.">
          <Text label="Application fee for new listings $" name="applicationFee" inputMode="decimal" hint="Each listing can change it" defaultValue={Number(s[P.applicationFeeMinor.key]) / 100} />
          <Text label="Deposit on new listings (% of one month's rent)" name="listingDepositPct" inputMode="decimal" hint="100 is one full month. Each listing can change it" defaultValue={Number(s[P.listingDepositBp.key]) / 100} />
          <Check name="autoListApproved" label="List a home by itself once it is approved" hint="When onboarding or turnover is approved, the home goes live on your rentals page. Off means you add the listing yourself." on={s[P.autoListApproved.key] as boolean} />
          <Check name="screeningRequired" label="A screening report is needed before approving" on={s[P.screeningRequired.key] as boolean} />
          <Check name="feeBeforeScreening" label="Screen only after the fee is paid or waived" on={s[P.feeBeforeScreening.key] as boolean} />
          <Text label="Income needed (times the rent)" name="incomeMultiple" inputMode="decimal" hint="0 means no rule" defaultValue={Number(s[P.incomeMultipleBp.key]) / 10_000} />
          <Text label="Days a signing link works" name="signLinkDays" inputMode="numeric" defaultValue={num(P.signLinkDays.key)} />
          <label className="flex flex-col gap-1 text-sm font-semibold sm:col-span-2">Move-in checklist (one step per line)
            <textarea name="moveInItems" rows={6} defaultValue={(s[P.moveInItems.key] as string[]).join('\n')} className="rounded-lg border border-subtle bg-surface px-3 py-2 font-normal" />
            <span className="text-xs font-normal text-fg-3">Lease signed, disclosures, deposit and first rent are checked by themselves.</span>
          </label>
        </Section>

        <Section title="Statements and taxes" sub="Owner statements are emailed when you issue them in Month end.">
          <Check name="statementPdf" label="Attach the statement PDF to the owner's email" hint="Off sends only a link to the owner portal." on={s[P.statementPdfEmail.key] as boolean} />
          <Text label="1099 threshold $" name="threshold1099" inputMode="decimal" hint="IRS: $2,000 for payments from 2026 ($600 before). Ask your tax adviser." defaultValue={Number(s[P.form1099ThresholdMinor.key]) / 100} />
          <Check name="owners1099" label="Prepare 1099-MISC for owners (rents collected)" on={s[P.owners1099Misc.key] as boolean} />
        </Section>

        <Section title="Repairs and approvals" sub="Who must agree before an owner's money is spent on a repair.">
          <Text label="Owner approves repairs above $" name="ownerApproval" inputMode="decimal" hint="0 means every repair" defaultValue={Number(s[P.ownerApprovalMinor.key]) / 100} />
          <Text label="A second team member approves above $" name="staffApproval" inputMode="decimal" hint="Never the person who asked" defaultValue={Number(s[P.staffApprovalMinor.key]) / 100} />
          <Check name="emergencySkips" label="Urgent repairs above this go ahead without asking the owner" hint="Off: above the limit the owner is always asked, urgent or not. On: urgent ones are fixed at any cost and the owner is emailed." on={s[P.emergencySkipsOwner.key] as boolean} />
          <Text label="Maintenance fee on vendor bills %" name="markupPct" inputMode="decimal" hint="0 means none; must be in the management agreement" defaultValue={Number(s[P.maintenanceMarkupBp.key]) / 100} />
          <Text label="Days a vendor job link works" name="jobLinkDays" inputMode="numeric" defaultValue={num(P.jobLinkDays.key)} />
          <Check name="vendorSeesTenant" label="Vendors see the tenant's name and phone" hint="So they can arrange access directly." on={s[P.vendorSeesTenant.key] as boolean} />
        </Section>

        <Section title="Service targets" sub="How fast repairs are answered. Late ones alert the person on call and the approvers (Maintenance shows the queue and the on-call rota).">
          <Text label="Office opens at (hour, 0-23)" name="hoursStart" inputMode="numeric" defaultValue={(s[P.businessHours.key] as { start: number }).start} />
          <Text label="Office closes at (hour, 1-24)" name="hoursEnd" inputMode="numeric" hint="Outside these hours a job is after-hours" defaultValue={(s[P.businessHours.key] as { end: number }).end} />
          <Text label="Acknowledge an emergency within (minutes)" name="emergencyAckMinutes" inputMode="numeric" hint="Around the clock" defaultValue={num(P.emergencyAckMinutes.key)} />
          <Text label="Acknowledge a routine job within (business days)" name="routineAckBusinessDays" inputMode="numeric" defaultValue={num(P.routineAckBusinessDays.key)} />
          <Text label="Owner answers a repair approval within (hours)" name="ownerReplyHours" inputMode="numeric" hint="A quarter of this for an emergency; each property can differ" defaultValue={num(P.ownerReplyHours.key)} />
          <Text label="Vendor accepts or declines within (hours)" name="vendorReplyHours" inputMode="numeric" hint="Then the backup vendor is suggested" defaultValue={num(P.vendorReplyHours.key)} />
        </Section>

        <Section title="Onboarding and records deadlines" sub="Brokerage rules you can tune. Deadlines appear on Brokerage records and alert the approvers.">
          <Check name="requireOnboardingApproval" label="A new property is approved before it is marketed" hint="A listing goes live only after the owner onboarding checklist is approved by a second person." on={s[P.requireOnboardingApproval.key] as boolean} />
          <Check name="requireTurnoverApproval" label="A home between tenants is approved before it is re-listed" hint="While a turnover checklist is open (keys back, rekey, smoke alarms, repairs), the home cannot be listed again." on={s[P.requireTurnoverApproval.key] as boolean} />
          <Text label="Decide an application within (days)" name="decisionDays" inputMode="numeric" defaultValue={num(P.decisionDays.key)} />
          <Check name="refundFeeWhenDeclined" label="Refund the application fee when an application is declined" hint="Your written criteria must say so." on={s[P.refundFeeWhenDeclined.key] as boolean} />
          <Text label="Refund a declined applicant's fee within (days)" name="feeRefundDays" inputMode="numeric" defaultValue={num(P.feeRefundDays.key)} />
          <Text label="Answer an accommodation request within (days)" name="accommodationDays" inputMode="numeric" defaultValue={num(P.accommodationDays.key)} />
          <Text label="Answer a dispute within (days)" name="disputeDays" inputMode="numeric" defaultValue={num(P.disputeDays.key)} />
          <Text label="Answer a complaint within (days)" name="complaintDays" inputMode="numeric" defaultValue={num(P.complaintDays.key)} />
        </Section>

        <Section title="Vendors and documents" sub="Rules for the people who do the work, and for uploads.">
          <Check name="vendorInsurance" label="Vendors need current insurance to be given a job" hint="A vendor with expired or missing insurance cannot get a work order." on={s[P.vendorInsuranceRequired.key] as boolean} />
          <Check name="vendorW9" label="A W-9 is needed before paying a vendor" hint="Needed for the 1099s at year end." on={s[P.vendorW9Required.key] as boolean} />
          <Text label="Alert approvers this many days before vendor insurance expires" name="insuranceAlertDays" inputMode="numeric" hint="0 means no alert" defaultValue={num(P.insuranceAlertDays.key)} />
          <Text label="Largest upload (MB)" name="documentMaxMb" inputMode="numeric" hint="4 at most; big photos are shrunk first" defaultValue={num(P.documentMaxMb.key)} />
        </Section>

        <Section title="Deposits" sub="After a tenant moves out.">
          <Text label="Days to refund a deposit" name="refundDays" inputMode="numeric" hint="30 at most; confirm with counsel" defaultValue={num(P.depositRefundDays.key)} />
        </Section>
        <Section title="Trust deposits and compliance" sub="The deposit check and the compliance calendar.">
          <Text label="Working days to deposit a payment" name="depositWorkingDays" inputMode="numeric" hint="TREC: 2 unless agreed otherwise in writing" defaultValue={num(P.depositWorkingDays.key)} />
          <Text label="Days after a period to finish its review" name="complianceDueDays" inputMode="numeric" defaultValue={num(P.complianceDueDays.key)} />
          <Check name="complianceSecondPerson" label="A different person approves a compliance review" hint="The preparer cannot approve their own review. Recommended on." on={s[P.complianceSecondPerson.key] as boolean} />
        </Section>
        <Section title="Dashboard" sub="Used by the operating dashboard.">
          <Text label="Owner statements due by day" name="statementDueDay" inputMode="numeric" hint="Of the next month" defaultValue={num(P.statementDueDay.key)} />
          <Text label="Servicing cost per occupied home $" name="servicingCost" inputMode="decimal" hint="A month; the plan assumes 24" defaultValue={dollars(num(P.servicingCostMinor.key))} />
        </Section>
        <Section title="Security and records" sub="Your trust account and tenant records are protected by these rules.">
          <Check name="staffMfaAll" label="Everyone on the team uses two-step sign-in" hint="Owners and admins always need it. Recommended on for trust money." on={s[P.staffMfaAll.key] as boolean} />
          <p className="text-sm text-fg-2 sm:col-span-2">Records are kept for at least four years, as Texas brokers must. A workspace with trust records from the last four years cannot be deleted.</p>
        </Section>
      </ActionForm>

      <Card className="w-full p-5" data-testid="book-lock">
        <CardHeader title="Lock the books" sub="Nothing can be recorded on or before the lock date, so filed statements and reconciled months cannot change. Corrections go in as new entries dated today." />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {lock ? <Pill tone="info">Locked through {lock.locked_through}</Pill> : <Pill tone="neutral">Not locked</Pill>}
          <ActionForm action={bookLockAction.bind(null, slug)} submit="Lock" className="flex flex-wrap items-end gap-3" testId="book-lock-form">
            <Text label="Lock through" name="lockedThrough" type="date" defaultValue={lock?.locked_through} />
          </ActionForm>
          {lock && ctx.role === 'owner' && <ActionForm action={bookLockAction.bind(null, slug)} submit="Unlock" variant="ghost" hidden={{ lockedThrough: '' }} confirm="Unlock the books? Past dates can be used again." />}
        </div>
      </Card>

      <Card className="w-full p-5" data-testid="custom-fields">
        <CardHeader title="Your own fields" sub="Extra details you want to keep, like a gate code or HOA contact. Fill them in on each property." />
        <div className="mt-3 flex flex-col gap-2">
          {fields.length === 0 && <p className="text-sm text-fg-3">No fields yet.</p>}
          {fields.map((f) => (
            <div key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle p-3 text-sm" data-testid="custom-field-row">
              <span><span className="font-semibold">{f.label}</span> <span className="text-xs text-fg-3">{f.entity} · {KIND[f.kind]}{f.choices.length ? `: ${f.choices.join(', ')}` : ''}{f.active ? '' : ' · off'}</span></span>
              <Panel label="Edit" title={`Edit ${f.label}`} action={saveCustomFieldAction.bind(null, slug)} submit="Save" hidden={{ id: f.id, entity: f.entity, kind: f.kind }} variant="secondary" plus={false}>
                <Text label="Name" name="label" defaultValue={f.label} />
                {f.kind === 'choice' && <Text label="Choices (commas between)" name="choices" defaultValue={f.choices.join(', ')} />}
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={f.active} /> In use</label>
              </Panel>
            </div>
          ))}
          <div>
            <Panel label="Add a field" title="Add a field" action={saveCustomFieldAction.bind(null, slug)} submit="Add" variant="secondary" testId="add-custom-field">
              <Choose label="For" name="entity" defaultValue="property">{CUSTOM_ENTITIES.map((e) => <option key={e} value={e}>{ENTITY[e]}</option>)}</Choose>
              <Text label="Name" name="label" hint="E.g. Gate code" />
              <Choose label="Kind" name="kind" defaultValue="text">{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Choose>
              <Text label="Choices (for a list, commas between)" name="choices" required={false} />
            </Panel>
          </div>
        </div>
      </Card>

      <Card className="w-full p-5">
        <CardHeader title="Bring in your properties" sub="Moving from another system? Paste a spreadsheet of properties, owners and tenants." />
        <Link href={`/${slug}/import`} className="mt-3 inline-block text-sm font-semibold text-accent-text hover:underline" data-testid="import-link">Import properties</Link>
      </Card>
    </Page>
  );
}

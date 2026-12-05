import { P, PAYMENT_METHODS } from '@rental/property';
import { workspaceSettings } from '@rental/property/server';
import { Card, PageTitle } from '@/components/kit/core';
import { saveSettingsAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Choose, formRow, Page, Text } from '../ui';

export const metadata = { title: 'Property settings' };

const METHOD = { ach: 'Online (processor)', check: 'Check', money_order: 'Money order', cashiers_check: "Cashier's check", transfer_in: 'Bank transfer' } as const;

export default async function PropertySettingsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'settings.manage');
  const s = await workspaceSettings(db, ctx.tenant.id);
  const num = (key: string) => s[key] as number;
  const methods = s[P.paymentMethods.key] as string[];

  return (
    <Page>
      <PageTitle title="Property settings" sub="How your business collects and pays out. A second approver and the no-overdraft rule are always on." />
      <Card className="p-4">
        <ActionForm action={saveSettingsAction.bind(null, slug)} submit="Save settings" className="flex flex-col items-start gap-4" testId="settings-form">
          <fieldset className="flex flex-wrap gap-4">
            <legend className="mb-1 text-[13px] font-semibold">Accepted payment methods</legend>
            {PAYMENT_METHODS.map((m) => (
              <label key={m} className="flex items-center gap-2 text-sm"><input type="checkbox" name="methods" value={m} defaultChecked={methods.includes(m)} /> {METHOD[m]}</label>
            ))}
          </fieldset>
          <div className={formRow}>
            <Choose label="A payment pays first" name="first" defaultValue={(s[P.allocationOrder.key] as string[])[0]}>
              <option value="deposit">Security deposit</option><option value="rent">Rent</option>
            </Choose>
            <Text label="Days to clear" name="clearingDays" inputMode="numeric" defaultValue={num(P.clearingDays.key)} />
            <Text label="New property fee %" name="fee" inputMode="decimal" defaultValue={num(P.managementBp.key) / 100} />
            <Text label="New property reserve $" name="reserve" inputMode="decimal" defaultValue={num(P.reserveMinor.key) / 100} />
            <Text label="Owner payout day" name="payoutDay" inputMode="numeric" defaultValue={num(P.payoutDay.key)} />
            <Text label="Smallest payout $" name="minimumPayout" inputMode="decimal" defaultValue={num(P.minimumPayoutMinor.key) / 100} />
            <Choose label="Owners are paid by" name="payoutMethod" defaultValue={s[P.payoutMethod.key] as string}>
              <option value="bank_transfer">Bank transfer</option><option value="check">Check</option>
            </Choose>
            <Text label="Bank change wait (hours)" name="coolingOff" inputMode="numeric" defaultValue={num(P.coolingOffHours.key)} />
          </div>
          <div className={formRow}>
            <Text label="New property minimum fee $" name="minimumFee" inputMode="decimal" defaultValue={num(P.minimumFeeMinor.key) / 100} />
            <Text label="Late fee $" name="lateFee" inputMode="decimal" hint="0 means no late fee" defaultValue={num(P.lateFeeMinor.key) / 100} />
            <Text label="Grace days" name="graceDays" inputMode="numeric" hint="At least 2" defaultValue={num(P.lateFeeGraceDays.key)} />
            <Text label="Late fee limit % of rent" name="lateFeeMax" inputMode="decimal" hint="Confirm with counsel" defaultValue={num(P.lateFeeMaxBp.key) / 100} />
            <Text label="Days to refund a deposit" name="refundDays" inputMode="numeric" hint="30 at most; confirm with counsel" defaultValue={num(P.depositRefundDays.key)} />
            <Text label="Your share of late fees %" name="lateFeeShare" inputMode="decimal" defaultValue={num(P.lateFeeCompanyBp.key) / 100} />
          </div>
        </ActionForm>
      </Card>
    </Page>
  );
}

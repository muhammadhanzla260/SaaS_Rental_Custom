import Link from 'next/link';
import { P } from '@rental/property';
import { listVendors, workspaceSettings, type VendorRow } from '@rental/property/server';
import { Card, EmptyState, PageTitle, Pill } from '@/components/kit/core';
import { saveVendorAction } from '@/server/actions/property';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { UploadDocument } from '../documents-table';
import { Panel } from '../panel';
import { Choose, Page, Table, Text } from '../ui';

export const metadata = { title: 'Vendors' };

const INSURANCE = { ok: ['Insured', 'success'], expiring: ['Expires soon', 'warning'], expired: ['Expired', 'danger'], missing: ['Not on file', 'danger'] } as const;
const W9 = { received: ['W-9 on file', 'success'], requested: ['W-9 requested', 'info'], missing: ['No W-9', 'warning'] } as const;

function VendorFields({ v }: { v?: VendorRow }) {
  return (
    <>
      <Text label="Trade" name="trade" defaultValue={v?.trade} placeholder="Plumbing, HVAC, cleaning…" />
      <Text label="Licence number" name="licenseNumber" required={false} defaultValue={v?.licenseNumber ?? undefined} />
      <Text label="Insurance expires" name="insuranceExpiresOn" type="date" required={false} defaultValue={v?.insuranceExpiresOn ?? undefined} hint="Upload the certificate below the list after saving." />
      <Choose label="W-9" name="w9Status" defaultValue={v?.w9Status ?? 'missing'}>
        <option value="missing">Not received</option><option value="requested">Requested</option><option value="received">Received</option>
      </Choose>
      <Text label="Tax ID, last 4 digits" name="taxIdLast4" required={false} inputMode="numeric" maxLength={4} defaultValue={v?.taxIdLast4 ?? undefined} hint="Only the last 4. Keep the full number on the W-9." />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="gets1099" defaultChecked={v ? v.gets1099 : true} /> Gets a 1099 at year end</label>
      {v && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={v.active} /> Active (can be given jobs)</label>}
      <Text label="Notes" name="notes" required={false} defaultValue={v?.notes ?? undefined} />
    </>
  );
}

export default async function VendorsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [vendors, s] = await Promise.all([listVendors(db, ctx.tenant.id), workspaceSettings(db, ctx.tenant.id)]);
  const manage = ctx.can('property.manage');
  const rules = [
    s[P.vendorInsuranceRequired.key] ? 'Vendors need current insurance to be given a job.' : 'Insurance is not checked before a job.',
    s[P.vendorW9Required.key] ? 'A W-9 is needed before a vendor is paid.' : 'W-9s are not checked before paying.',
  ].join(' ');

  return (
    <Page>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle title="Vendors" sub={`The people who do the work. ${rules} Change this in Property settings.`} />
        {manage && (
          <Panel label="Add vendor" title="Add a vendor" sub="A person or a company. You need an email or a phone number to reach them." action={saveVendorAction.bind(null, slug)} submit="Save vendor" testId="add-vendor">
            <Text label="Company" name="company" required={false} />
            <Text label="Contact name" name="name" required={false} />
            <Text label="Email" name="email" type="email" required={false} />
            <Text label="Phone" name="phone" type="tel" required={false} />
            <VendorFields />
          </Panel>
        )}
      </div>
      <Card className="p-0" data-testid="vendors">
        {vendors.length === 0 ? <EmptyState title="No vendors yet" sub="Add your plumber, electrician, cleaner and handyman so you can send them jobs." /> : (
          <Table head={['Vendor', 'Trade', 'Insurance', 'W-9', 'Papers', '']}>
            {vendors.map((v) => {
              const [ins, insTone] = INSURANCE[v.insurance];
              const [w9, w9Tone] = W9[v.w9Status];
              return (
                <tr key={v.partyId} className={v.active ? '' : 'opacity-60'} data-testid="vendor-row">
                  <td><span className="font-semibold">{v.name}</span>{!v.active && <Pill tone="neutral">Inactive</Pill>}<span className="block text-xs text-fg-3">{[v.email, v.phone].filter(Boolean).join(' · ') || 'No contact details'}</span></td>
                  <td>{v.trade}{v.licenseNumber && <span className="block text-xs text-fg-3">Licence {v.licenseNumber}</span>}</td>
                  <td><Pill tone={insTone}>{ins}</Pill>{v.insuranceExpiresOn && <span className="block text-xs text-fg-3">{v.insuranceExpiresOn}</span>}</td>
                  <td><Pill tone={w9Tone}>{w9}</Pill>{v.gets1099 && <span className="block text-xs text-fg-3">1099</span>}</td>
                  <td><Link href={`/${slug}/property/documents?about=vendor`} className="text-accent-text hover:underline">{v.documents}</Link></td>
                  <td>
                    {manage && (
                      <div className="flex flex-wrap justify-end gap-2">
                        <UploadDocument slug={slug} subject={{ type: 'vendor', id: v.partyId, name: v.name }} label="Add paper" defaultKind="insurance" variant="secondary" />
                        <Panel label="Edit" title={`Edit ${v.name}`} action={saveVendorAction.bind(null, slug)} submit="Save" hidden={{ partyId: v.partyId }} variant="secondary" plus={false} testId="edit-vendor">
                          <VendorFields v={v} />
                        </Panel>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
    </Page>
  );
}

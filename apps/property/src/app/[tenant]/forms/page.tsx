import Link from 'next/link';
import { FORM_KIND_LABELS, FORM_SOURCE_LABELS, FORM_STAGE_LABELS, P, SIGNER_ROLE_LABELS, TREC_LINK_LABELS } from '@rental/property';
import { associationAccess, associationFormStatus, listFormTemplates, regulatorFormStatus, workspaceSettings } from '@rental/property/server';
import { Card, CardHeader, EmptyState, Notice, PageTitle, Pill } from '@rental/ui';
import { brokerNoticesAction, uploadFormAction, uploadPartAction } from '@/server/actions/forms';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../action-form';
import { Panel } from '../panel';
import { Page, Table, Text } from '../ui';
import { FormUploadFields } from './upload-fields';
import { LEGAL } from '@rental/ui/legal';

/** The forms a broker needs most first: the lease, then the application, the condition form, the listing agreement. */
const KIND_ORDER = ['lease', 'application', 'other', 'addendum', 'notice', 'owner_agreement'];

export const metadata = { title: 'Forms' };

export default async function FormsPage({ params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const ctx = await pageContext(slug, 'property.view');
  const [forms, trec, settings, access, txr] = await Promise.all([
    listFormTemplates(db, ctx.tenant.id), regulatorFormStatus(db, ctx.tenant.id), workspaceSettings(db, ctx.tenant.id), associationAccess(db, ctx.tenant.id), associationFormStatus(db, ctx.tenant.id),
  ]);
  const admin = ctx.can('settings.manage');
  const s = settings as Record<string, unknown>;
  const noticesOn = !!s[P.trecNotices.key];

  return (
    <Page>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle title="Forms" sub="Your forms, uploaded once: TREC notices, your Texas REALTORS forms from zipForm, your attorney's forms. Each copy fills itself from the lease or the owner and is signed online." />
        {admin && (
          <Panel label="Add a form" title="Add a form" sub="Upload the blank PDF. We read its fill-in fields and match each one to your data; you check the matches next." action={uploadFormAction.bind(null, slug)} parts={uploadPartAction.bind(null, slug)} submit="Add the form" testId="add-form">
            <FormUploadFields association={!!access} />
          </Panel>
        )}
      </div>

      {access ? (
        <Card className="flex flex-col gap-4 p-5" data-testid="txr-forms">
          <CardHeader title="Texas REALTORS forms" sub={`For members only: switched on for your brokerage${access.board ? ` (${access.board})` : ''} on ${access.grantedAt}. Upload each blank form once from zipForm, draw its boxes, and it is ready: send it to sign from a lease or an owner, or print it to sign on paper.`} />
          {(['Residential', 'Commercial'] as const).map((group) => (
            <div key={group} className="flex flex-col gap-2">
              <span className="text-sm font-semibold">{group}</span>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                {txr.filter((f) => f.group === group).sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)).map((f) => (
                  <div key={f.key} className="flex flex-col gap-2 rounded-lg border border-subtle p-4 text-sm" data-testid={`txr-${f.key}`}>
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold">{f.name}</span>
                      <Pill tone={f.ready ? 'success' : f.templateId ? 'warning' : 'neutral'}>{f.ready ? 'Ready' : !f.templateId ? 'Not added' : f.boxes ? 'Check the boxes' : 'No boxes yet'}</Pill>
                    </div>
                    <span className="text-xs text-fg-3">{f.code}</span>
                    <span className="text-fg-2">{f.use}</span>
                    {f.templateId && (f.ready ? <Link href={`/${slug}/forms/${f.templateId}`} className="font-semibold text-accent-text hover:underline">Open</Link>
                      : <Link href={`/${slug}/forms/${f.templateId}?edit=1#boxes`} className="inline-flex min-h-11 items-center self-start rounded-md bg-accent px-3 font-semibold text-white" data-testid="draw-boxes">Draw the boxes</Link>)}
                    {admin && !f.templateId && (
                      <Panel label="Upload it" title={`Add the ${f.name}`} sub={`In zipForm, open a blank ${f.code} and save it as a PDF, then upload it here. You draw where each detail goes next.`}
                        action={uploadFormAction.bind(null, slug)} parts={uploadPartAction.bind(null, slug)} submit="Add" hidden={{ catalogKey: f.key }} variant="secondary" plus={false} testId={`upload-${f.key}`}>
                        <FormUploadFields catalog versionDate />
                      </Panel>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </Card>
      ) : (
        <Notice kind="warning">
          <span className="block font-semibold">Texas REALTORS forms are for members only</span>
          The lease, listing agreement, application and condition form from zipForm can be used here once we have checked your brokerage is a member.
          <a href={`mailto:${LEGAL.emails.support}?subject=${encodeURIComponent('Switch on Texas REALTORS forms')}&body=${encodeURIComponent('Brokerage name:\nNRDS member number:\nLocal board (for example SABOR):\n')}`}
            className="mt-2 inline-flex min-h-11 items-center rounded-md bg-accent px-3 font-semibold text-white" data-testid="ask-txr">Ask to switch them on</a>
          <span className="mt-1 block text-xs">Send your NRDS member number and board. We reply within one working day.</span>
        </Notice>
      )}

      <Card className="flex flex-col gap-4 p-5" data-testid="trec-forms">
        <CardHeader title="Texas Real Estate Commission (TREC) forms" sub="TREC does not publish management agreements or leases: add those from zipForm or your attorney below. These three TREC forms apply to property management." />
        <div className="grid gap-3 md:grid-cols-3">
          {trec.map((f) => (
            <div key={f.key} className="flex flex-col gap-2 rounded-lg border border-subtle p-4 text-sm" data-testid={`trec-${f.key}`}>
              <div className="flex items-start justify-between gap-2">
                <span className="font-semibold">{f.name}</span>
                <Pill tone={f.status === 'current' ? 'success' : f.status === 'outdated' ? 'warning' : 'neutral'}>{f.key === 'trec_cn' ? 'Link only' : f.status === 'current' ? 'Up to date' : f.status === 'outdated' ? 'New version out' : 'Not added'}</Pill>
              </div>
              <span className="text-xs text-fg-3">{f.code} · effective {f.effectiveOn}</span>
              <span className="text-fg-2">{f.use}</span>
              <a href={f.url} target="_blank" rel="noopener" className="font-semibold text-accent-text hover:underline">Get it from TREC ↗</a>
              {f.templateId && <Link href={`/${slug}/forms/${f.templateId}`} className="font-semibold text-accent-text hover:underline">Open</Link>}
              {admin && f.key !== 'trec_cn' && !f.templateId && (
                <Panel label="Upload it" title={`Add the ${f.name}`} sub={`Download ${f.code} from TREC (the link above), then upload it here.`} action={uploadFormAction.bind(null, slug)} parts={uploadPartAction.bind(null, slug)} submit="Add" hidden={{ catalogKey: f.key }} variant="secondary" plus={false} testId={`upload-${f.key}`}>
                  <FormUploadFields catalog trecCode={f.code} />
                </Panel>
              )}
              {admin && f.templateId && f.status === 'outdated' && (
                <Panel label="Upload the new version" title={`New version of the ${f.name}`} sub={`TREC's current version is ${f.code}, effective ${f.effectiveOn}.`} action={uploadFormAction.bind(null, slug)} parts={uploadPartAction.bind(null, slug)} submit="Add" hidden={{ catalogKey: f.key, replaces: f.templateId }} plus={false}>
                  <FormUploadFields catalog trecCode={f.code} />
                </Panel>
              )}
            </div>
          ))}
        </div>
        {admin && (
          <ActionForm action={brokerNoticesAction.bind(null, slug)} submit="Save" variant="secondary" testId="broker-notices" className="flex flex-col gap-3 rounded-lg border border-subtle p-4 [&>button]:self-start">
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="trecNotices" defaultChecked={noticesOn} className="mt-1" />
              <span><span className="font-semibold">Show the TREC notices on our public pages</span>
                <span className="block text-fg-3">Links named &ldquo;{TREC_LINK_LABELS.iabs}&rdquo; and &ldquo;{TREC_LINK_LABELS.cn}&rdquo; on your rentals, applications, signing pages and portals.</span></span>
            </label>
            <div className="flex flex-wrap gap-3">
              <Text label="TREC license number" name="license" required={false} defaultValue={String(s[P.brokerLicense.key] ?? '')} />
              <Text label="Your own IABS link (optional)" name="iabsUrl" type="url" required={false} defaultValue={String(s[P.iabsUrl.key] ?? '')} className="w-80"
                hint="Leave blank to use the IABS form uploaded above." />
            </div>
          </ActionForm>
        )}
        {!admin && <Notice kind="info">TREC notices on public pages: {noticesOn ? 'on' : 'off'}.</Notice>}
      </Card>

      <Card className="p-0" data-testid="form-library">
        <div className="p-5 pb-0"><CardHeader title={`Your forms (${forms.length})`} sub="A form that is required for a step must be signed (here, or uploaded as signed elsewhere) before that step is done." /></div>
        {forms.length === 0 ? <EmptyState title="No forms yet" sub="Add your management agreement and lease from zipForm, and the TREC forms above." /> : (
          <Table head={['Form', 'What it is', 'Required for', 'Signed by', 'Fields and boxes matched', 'Version']}>
            {forms.map((f) => {
              const fillable = f.fields.filter((x) => x.type !== 'signature').length;
              return (
                <tr key={f.id} data-testid="form-row">
                  <td><Link href={`/${slug}/forms/${f.id}`} className="font-semibold text-accent-text hover:underline">{f.name}</Link>{!f.reviewed && <> <Pill tone="warning">Check the matches</Pill></>}<span className="block text-xs text-fg-3">{FORM_SOURCE_LABELS[f.source]}</span></td>
                  <td>{FORM_KIND_LABELS[f.kind]}</td>
                  <td>{f.requiredFor ? FORM_STAGE_LABELS[f.requiredFor] : '-'}</td>
                  <td>{f.signerRoles.length ? f.signerRoles.map((r) => SIGNER_ROLE_LABELS[r].split(' (')[0]).join(', ') : 'Nobody (given)'}</td>
                  <td>{fillable ? `${Object.keys(f.mapping).length} of ${fillable}` : 'No boxes yet'}</td>
                  <td className="whitespace-nowrap">{f.formCode ?? ''}{f.effectiveOn ? ` · ${f.effectiveOn}` : ''}{f.versions > 1 ? ` · v${f.versions}` : ''}{f.outdated && <> <Pill tone="warning">New version out</Pill></>}</td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
      <p className="text-sm text-fg-3">Anyone can check a signed copy at <Link href="/sign/verify" className="text-accent-text underline">/sign/verify</Link>: it says whether the PDF is exactly what was signed.</p>
    </Page>
  );
}

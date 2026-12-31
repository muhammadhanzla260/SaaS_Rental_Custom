import Link from 'next/link';
import { notFound } from 'next/navigation';
import { associationForm, FORM_DATA_KEYS, FORM_KIND_LABELS, FORM_SOURCE_LABELS, FORM_STAGE_LABELS, FORM_STAGES, parseBox, regulatorForm, SIGNER_ROLE_LABELS, SIGNER_ROLES } from '@rental/property';
import { boxesVersion, formTemplate } from '@rental/property/server';
import { Card, CardHeader, Notice, PageTitle, Pill } from '@rental/ui';
import { retireFormAction, saveFormAction, uploadFormAction, uploadPartAction } from '@/server/actions/forms';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ActionForm } from '../../action-form';
import { Panel } from '../../panel';
import { Choose, Page, Table, Text } from '../../ui';
import { FormUploadFields } from '../upload-fields';
import { BoxEditor } from './box-editor';

export const metadata = { title: 'Form' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GROUPS = [...new Set(FORM_DATA_KEYS.map((k) => k.group))];

/** A form opens to look at; an admin presses Edit to change its boxes, matches and settings. */
export default async function FormPage({ params, searchParams }: { params: Promise<{ tenant: string; id: string }>; searchParams: Promise<{ edit?: string }> }) {
  const { tenant: slug, id } = await params;
  const { edit } = await searchParams;
  if (!UUID.test(id)) notFound();
  const ctx = await pageContext(slug, 'property.view');
  const t = await formTemplate(db, ctx.tenant.id, id).catch(() => null);
  if (!t) notFound();
  const admin = ctx.can('settings.manage') && t.active;
  const editing = admin && edit === '1';
  const viewer = ctx.can('property.manage');
  const base = `/${slug}/forms/${t.id}`;
  const btn = 'inline-flex min-h-11 items-center rounded-md px-3 text-sm font-semibold';
  const reg = regulatorForm(t.catalogKey);
  const fields = t.fields.filter((f) => f.type !== 'signature' && !parseBox(f.name));
  const signatureFields = t.fields.filter((f) => f.type === 'signature');
  const assoc = associationForm(t.catalogKey);
  const boxes = t.fields.flatMap((f) => {
    const b = parseBox(f.name);
    return b ? [{ ...b, type: f.type === 'check' ? ('check' as const) : ('text' as const), fills: t.mapping[f.name] ?? '' }] : [];
  });
  const fieldMatches = Object.keys(t.mapping).filter((k) => !parseBox(k)).length;

  return (
    <Page>
      <Link href={`/${slug}/forms`} className="text-sm text-accent-text hover:underline">← Forms</Link>
      <PageTitle title={t.name} sub={`${FORM_KIND_LABELS[t.kind]} · ${FORM_SOURCE_LABELS[t.source]}${t.formCode ? ` · ${t.formCode}` : ''}${t.effectiveOn ? ` · version of ${t.effectiveOn}` : ''}`}
        actions={<div className="flex flex-wrap gap-2">
          <a href={`/${slug}/forms/${t.id}/preview`} target="_blank" rel="noopener" className={`${btn} border border-subtle hover:bg-surface-2`} data-testid="form-preview">Sample copy</a>
          {admin && !editing && <Link href={`${base}?edit=1`} className={`${btn} bg-accent text-white`} data-testid="form-edit">Edit</Link>}
          {editing && <Link href={base} className={`${btn} bg-accent text-white`} data-testid="form-done">Done editing</Link>}
          {editing && (
            <Panel label="New version" title={`New version of ${t.name}`} sub="Upload the new PDF. Fields with the same name keep their matches; packets already sent keep the old version." action={uploadFormAction.bind(null, slug)} parts={uploadPartAction.bind(null, slug)} submit="Add the version"
              hidden={{ replaces: t.id, ...(t.catalogKey ? { catalogKey: t.catalogKey } : { name: t.name, kind: t.kind, source: t.source }) }} variant="secondary" plus={false} testId="form-new-version">
              <FormUploadFields catalog trecCode={reg?.code} />
              {!t.catalogKey && <><Text label="Form number" name="formCode" required={false} defaultValue={t.formCode ?? ''} /><Text label="Version date" name="effectiveOn" type="date" required={false} /></>}
              {SIGNER_ROLES.filter((r) => t.signerRoles.includes(r)).map((r) => <input key={r} type="hidden" name={`signer_${r}`} value="on" />)}
              {t.requiredFor && <input type="hidden" name="requiredFor" value={t.requiredFor} />}
            </Panel>
          )}
        </div>} />

      {!t.active && <Notice kind="info">This is an old version. It is kept because packets used it.</Notice>}
      {t.outdated && reg && <Notice kind="warning">TREC has a newer {reg.code}, effective {reg.effectiveOn}. <a href={reg.url} target="_blank" rel="noopener" className="font-semibold underline">Get it from TREC</a>, then upload it as a new version.</Notice>}
      {t.active && !t.reviewed && (fields.length
        ? <Notice kind="warning">We guessed what each field fills with from its name. Check each match below and open a sample copy, then save: the form can be sent to sign only after that.{admin && !editing && <> <Link href={`${base}?edit=1`} className="font-semibold underline">Press Edit to check them.</Link></>}</Notice>
        : <Notice kind="warning">This PDF has no fill-in fields (zipForm saves flat PDFs). Draw a box wherever Rent Hatch should write something, choose what it fills with, and save the boxes: the form can be sent or printed after that.{admin && !editing && <> <Link href={`${base}?edit=1#boxes`} className="font-semibold underline">Press Edit to draw them.</Link></>}</Notice>)}
      {reg && <Notice kind="info">{reg.use}</Notice>}
      {assoc && <Notice kind="info">{assoc.code}: {assoc.use} Your own copy from zipForm, for your brokerage only (Texas REALTORS members).</Notice>}

      {editing ? (
      <ActionForm action={saveFormAction.bind(null, slug)} submit={t.reviewed ? 'Save' : 'Looks right, save'} hidden={{ id: t.id }} testId="form-settings" className="flex flex-col gap-4 [&>button]:self-start">
          <Card className="flex flex-col gap-4 p-5">
            <CardHeader title="How it is used" />
            <div className="flex flex-wrap gap-4">
              {!t.catalogKey && <Text label="Name" name="name" defaultValue={t.name} disabled={!admin} />}
              <Choose label="Required for" name="requiredFor" defaultValue={t.requiredFor ?? ''}>
                <option value="">Not required (send when needed)</option>
                {FORM_STAGES.map((s) => <option key={s} value={s}>{FORM_STAGE_LABELS[s]}</option>)}
              </Choose>
            </div>
            <fieldset className="flex flex-col gap-1 text-sm">
              <legend className="mb-1 font-semibold">Who signs it</legend>
              {SIGNER_ROLES.map((r) => <label key={r} className="flex items-center gap-2"><input type="checkbox" name={`signer_${r}`} defaultChecked={t.signerRoles.includes(r)} disabled={!admin} /> {SIGNER_ROLE_LABELS[r]}</label>)}
              <span className="text-xs text-fg-3">Nobody ticked: the form is given, not signed (it still goes in the packet and the signer acknowledges it).</span>
            </fieldset>
          </Card>
  
          {fields.length > 0 && <Card className="p-0" data-testid="form-fields">
            <div className="p-5 pb-0">
              <CardHeader title={`What each field fills with (${fieldMatches} of ${fields.length} matched)`}
                sub="We matched by the field names; check each one. A field left on “Leave blank” is filled by hand on the PDF or left empty. Open a sample copy to see it filled." />
            </div>
  
              <Table head={['Field on the PDF', 'Fills with']}>
                {fields.map((f) => (
                  <tr key={f.name} data-testid="form-field">
                    <td><span className="font-mono text-xs">{f.name}</span>{f.type === 'check' && <span className="ml-2 text-xs text-fg-3">(check box)</span>}</td>
                    <td>
                      <select name={`map:${f.name}`} defaultValue={t.mapping[f.name] ?? ''} disabled={!admin} aria-label={`What ${f.name} fills with`} className="w-72 rounded-md border border-subtle bg-surface px-2 py-1 text-sm">
                        <option value="">Leave blank</option>
                        {GROUPS.map((g) => {
                          const keys = FORM_DATA_KEYS.filter((k) => k.group === g && (f.type === 'check' ? k.type === 'check' : k.type === 'text'));
                          return keys.length ? <optgroup key={g} label={g}>{keys.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</optgroup> : null;
                        })}
                      </select>
                    </td>
                  </tr>
                ))}
              </Table>
            {signatureFields.length > 0 && <p className="p-5 pt-3 text-xs text-fg-3">{signatureFields.length} signature field{signatureFields.length === 1 ? '' : 's'} on the PDF: they show the signer&rsquo;s typed name once signed.</p>}
          </Card>}
        </ActionForm>
      ) : (
        <Card className="flex flex-col gap-3 p-5" data-testid="form-view">
          <CardHeader title="How it is used" />
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
            <dt className="text-fg-3">Required for</dt><dd>{t.requiredFor ? FORM_STAGE_LABELS[t.requiredFor] : 'Not required (send when needed)'}</dd>
            <dt className="text-fg-3">Who signs</dt><dd>{t.signerRoles.length ? SIGNER_ROLES.filter((r) => t.signerRoles.includes(r)).map((r) => SIGNER_ROLE_LABELS[r]).join(', ') : 'Nobody: it is given, and the signer acknowledges it'}</dd>
            {fields.length > 0 && <><dt className="text-fg-3">Fill-in fields</dt><dd>{fieldMatches} of {fields.length} matched</dd></>}
            <dt className="text-fg-3">Boxes</dt><dd>{boxes.length ? `${boxes.length} placed` : 'None'}</dd>
          </dl>
          {fields.length > 0 && (
            <details className="text-sm"><summary className="flex min-h-11 cursor-pointer items-center font-semibold">What each field fills with</summary>
              <Table head={['Field on the PDF', 'Fills with']} fit>
                {fields.map((f) => <tr key={f.name}><td className="font-mono text-xs">{f.name}</td><td>{FORM_DATA_KEYS.find((k) => k.key === t.mapping[f.name])?.label ?? <span className="text-fg-3">Left blank</span>}</td></tr>)}
              </Table>
            </details>
          )}
          {admin && <p className="text-xs text-fg-3">To change any of this, the boxes or the fields, press Edit.</p>}
        </Card>
      )}

      <Card id="boxes" className="flex scroll-mt-20 flex-col gap-3 p-4 sm:p-5" data-testid="form-boxes">
        {editing ? (
          <>
            <CardHeader title="Boxes on the pages"
              sub="For a PDF without fill-in fields, or a detail its fields miss: draw a box where Rent Hatch writes a value, a signature, a date or initials. Copy the initials box to every page. Then open a sample copy to check." />
            <BoxEditor slug={slug} formId={t.id} kind={t.kind} initial={boxes} canEdit version={boxesVersion(t.fields, t.mapping)} />
          </>
        ) : (
          <>
            <CardHeader title="The form" sub={boxes.length ? 'Every page, with the boxes where Rent Hatch writes. Open a sample copy to see it filled in.' : 'Every page, as uploaded. Open a sample copy to see it filled in.'} />
            {viewer ? <BoxEditor slug={slug} formId={t.id} kind={t.kind} initial={boxes} canEdit={false} version={boxesVersion(t.fields, t.mapping)} />
              : <p className="text-sm text-fg-3">{boxes.length ? `${boxes.length} boxes placed.` : 'No boxes.'} Open a sample copy to see it.</p>}
          </>
        )}
      </Card>

      <Card className="p-0">
        <div className="p-5 pb-0"><CardHeader title="Versions" /></div>
        <Table head={['Version', 'Added', 'Used in packets', '']}>
          {t.history.map((h) => (
            <tr key={h.id}>
              <td>{h.formCode ?? ''}{h.effectiveOn ? ` · ${h.effectiveOn}` : ''}</td>
              <td>{h.createdAt}</td>
              <td>{h.used}</td>
              <td>{h.active ? <Pill tone="success">In use</Pill> : h.id === t.id ? 'This one' : <Link href={`/${slug}/forms/${h.id}`} className="text-accent-text hover:underline">Open</Link>}</td>
            </tr>
          ))}
        </Table>
      </Card>

      {editing && (
        <ActionForm action={retireFormAction.bind(null, slug)} submit="Stop using this form" variant="danger" hidden={{ id: t.id }} confirm={`Stop using ${t.name}? Packets that used it keep it.`} testId="form-retire" />
      )}
    </Page>
  );
}

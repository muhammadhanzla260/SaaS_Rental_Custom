import { DOCUMENT_ACCEPT, DOCUMENT_KIND_LABELS, DOCUMENT_KINDS, type DocumentRow, type DocumentSubject } from '@rental/property/server';
import { EmptyState, Pill } from '@/components/kit/core';
import { removeDocumentAction, updateDocumentAction, uploadDocumentAction } from '@/server/actions/property';
import { ActionForm } from './action-form';
import { Panel } from './panel';
import { Choose, Table, Text } from './ui';

const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const canShare = (t: DocumentSubject) => ({ owner: t !== 'vendor' && t !== 'tenant', tenant: t === 'property' || t === 'lease' || t === 'tenant' });

function Kinds({ defaultValue }: { defaultValue?: string }) {
  return (
    <Choose label="What it is" name="kind" defaultValue={defaultValue ?? 'other'}>
      {DOCUMENT_KINDS.map((k) => <option key={k} value={k}>{DOCUMENT_KIND_LABELS[k]}</option>)}
    </Choose>
  );
}

function Share({ type, owner, tenant }: { type: DocumentSubject | null; owner?: boolean; tenant?: boolean }) {
  const can = type ? canShare(type) : { owner: true, tenant: true };
  return (
    <fieldset className="flex flex-col gap-2 text-sm">
      <legend className="mb-1 font-semibold">Who else can see it</legend>
      {can.owner && <label className="flex items-center gap-2"><input type="checkbox" name="shareOwner" defaultChecked={owner} /> The owner, in their portal</label>}
      {can.tenant && <label className="flex items-center gap-2"><input type="checkbox" name="shareTenant" defaultChecked={tenant} /> The tenant, in their portal</label>}
      {!can.owner && !can.tenant && <p className="text-fg-3">Only your team.</p>}
      <p className="text-xs text-fg-3">Your team always sees every document.</p>
    </fieldset>
  );
}

/**
 * Upload button. Either `subject` is fixed (on a vendor or a lease), or the person picks from `choices`
 * ("type:id" values, grouped).
 */
export function UploadDocument({ slug, subject, choices, label = 'Upload', defaultKind, variant = 'primary' }: {
  slug: string; subject?: { type: DocumentSubject; id: string; name: string }; label?: string; defaultKind?: string; variant?: 'primary' | 'secondary';
  choices?: { group: string; options: { value: string; label: string }[] }[];
}) {
  return (
    <Panel label={label} title={subject ? `Add a document for ${subject.name}` : 'Add a document or photo'} sub="PDFs, photos, Word and Excel files, up to 4 MB. Big photos are shrunk for you."
      action={uploadDocumentAction.bind(null, slug)} submit="Upload file" testId="upload-document" variant={variant} plus={variant === 'primary'}
      hidden={subject ? { subjectType: subject.type, subjectId: subject.id } : undefined}>
      <label className="flex flex-col gap-1 text-sm font-semibold">File
        <input type="file" name="file" required accept={DOCUMENT_ACCEPT} className="text-sm font-normal" />
      </label>
      {!subject && choices && (
        <Choose label="About" name="subject">
          {choices.map((g) => <optgroup key={g.group} label={g.group}>{g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>)}
        </Choose>
      )}
      <Kinds defaultValue={defaultKind} />
      <Text label="Title" name="title" required={false} hint="Leave blank to use the file name." />
      <Share type={subject?.type ?? null} />
    </Panel>
  );
}

/** A list of documents with open, edit and remove. */
export function DocumentsTable({ slug, docs, manage, showSubject = true, empty = 'No documents yet' }: {
  slug: string; docs: DocumentRow[]; manage: boolean; showSubject?: boolean; empty?: string;
}) {
  if (docs.length === 0) return <EmptyState title={empty} sub="Upload leases, inspection photos, invoices, W-9s and agreements." />;
  return (
    <Table head={['Document', ...(showSubject ? ['About'] : []), 'Shared with', 'Added', '']}>
      {docs.map((d) => (
        <tr key={d.id} data-testid="document-row">
          <td>
            <a href={`/${slug}/property/documents/${d.id}`} target="_blank" rel="noopener" className="font-semibold text-accent-text hover:underline">{d.title}</a>
            <span className="block text-xs text-fg-3">{DOCUMENT_KIND_LABELS[d.kind]} · {d.filename} · {size(d.size)}</span>
          </td>
          {showSubject && <td>{d.subject}{d.property && d.subjectType !== 'property' && <span className="block text-xs text-fg-3">{d.property}</span>}</td>}
          <td className="whitespace-nowrap">
            {!d.shareOwner && !d.shareTenant ? <Pill tone="neutral">Team only</Pill> : (
              <span className="flex flex-wrap gap-1">{d.shareOwner && <Pill tone="info">Owner</Pill>}{d.shareTenant && <Pill tone="info">Tenant</Pill>}</span>
            )}
          </td>
          <td className="whitespace-nowrap text-xs">{d.at.slice(0, 10)}<span className="block text-fg-3">{d.by}</span></td>
          <td>
            {manage && (
              <div className="flex flex-wrap justify-end gap-2">
                <Panel label="Edit" title={`Edit ${d.title}`} action={updateDocumentAction.bind(null, slug)} submit="Save" hidden={{ id: d.id }} variant="secondary" plus={false}>
                  <Text label="Title" name="title" defaultValue={d.title} />
                  <Kinds defaultValue={d.kind} />
                  <Share type={d.subjectType} owner={d.shareOwner} tenant={d.shareTenant} />
                </Panel>
                <ActionForm action={removeDocumentAction.bind(null, slug)} submit="Remove" variant="ghost" hidden={{ id: d.id }}
                  confirm={`Remove "${d.title}"? It disappears from every list and portal. The record is kept.`} />
              </div>
            )}
          </td>
        </tr>
      ))}
    </Table>
  );
}

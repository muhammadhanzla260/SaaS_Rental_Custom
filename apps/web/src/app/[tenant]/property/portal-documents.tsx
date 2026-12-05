import { DOCUMENT_KIND_LABELS, type DocumentKind } from '@rental/property/server';
import { Card, CardHeader, EmptyState } from '@/components/kit/core';
import { Table } from './ui';

/** Documents the property manager shared with this owner or tenant. */
export function PortalDocuments({ base, docs }: { base: string; docs: { id: string; title: string; kind: DocumentKind; property: string | null; at: string }[] }) {
  return (
    <Card className="p-4" data-testid="portal-documents">
      <CardHeader title="Documents" sub="Shared with you by your property manager." />
      {docs.length === 0 ? <EmptyState title="No documents shared yet" /> : (
        <Table fit head={['Document', 'Property', 'Added']}>
          {docs.map((d) => (
            <tr key={d.id}>
              <td><a href={`${base}/documents/${d.id}`} target="_blank" rel="noopener" className="font-semibold text-accent-text hover:underline">{d.title}</a>
                <span className="block text-xs text-fg-3">{DOCUMENT_KIND_LABELS[d.kind]}</span></td>
              <td>{d.property ?? '-'}</td>
              <td className="whitespace-nowrap">{d.at.slice(0, 10)}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

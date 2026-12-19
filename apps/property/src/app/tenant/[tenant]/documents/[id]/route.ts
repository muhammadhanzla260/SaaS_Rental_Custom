import { portalDocumentResponse } from '@/server/portal-document';

/** A document the tenant's property manager shared with them. */
export async function GET(req: Request, { params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant, id } = await params;
  return portalDocumentResponse(req, 'tenant', tenant, id);
}

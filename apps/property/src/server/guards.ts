import 'server-only';
import { notFound } from 'next/navigation';
import { canProperty, type PropertyPermission } from '@rental/property';
import { getTenantContext } from './context';

/**
 * Page-level gate. Read-only support sessions may look at every page; members without the permission get
 * a 404 (pages are not advertised).
 */
export async function pageContext(slug: string, permission?: PropertyPermission) {
  const ctx = await getTenantContext(slug);
  if (permission && !ctx.impersonation && !canProperty(ctx.role, permission, ctx.membership?.permissions ?? [])) notFound();
  return ctx;
}

/** Every page of this app belongs to the property product: a workspace that does not run it gets "not found". */
export async function requireVertical(slug: string, vertical: 'property') {
  const ctx = await getTenantContext(slug);
  if (!ctx.tenant.verticals.includes(vertical)) notFound();
  return ctx;
}

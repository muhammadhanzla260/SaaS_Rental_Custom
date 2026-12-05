import 'server-only';
import { notFound } from 'next/navigation';
import type { Permission } from '@rental/core';
import { getTenantContext } from './context';

/**
 * Page-level gate. Read-only support sessions may look at every settings
 * page; members without the permission get a 404 (pages are not advertised).
 */
export async function pageContext(slug: string, permission?: Permission) {
  const ctx = await getTenantContext(slug);
  if (permission && !ctx.impersonation) {
    const { can } = await import('@rental/core');
    if (!can(ctx.role, permission, ctx.membership?.permissions ?? [])) notFound();
  }
  return ctx;
}

/**
 * A section that belongs to one vertical: a workspace that does not run it gets "not found", so car-only
 * workspaces never open event pages and event-only workspaces never open car pages (QA AM-05).
 */
export async function requireVertical(slug: string, vertical: 'events' | 'cars' | 'property') {
  const ctx = await getTenantContext(slug);
  if (!ctx.tenant.verticals.includes(vertical)) notFound();
  return ctx;
}

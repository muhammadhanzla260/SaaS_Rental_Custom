/**
 * Saving and removing a business's connection to an outside service. Keys are sealed before they are
 * stored and never come back to the browser: staff see only the provider, test or live, and a hint.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { audit, encryptSecret, OrgError, type Actor, type Db } from '@rental/db';
import { CONNECTION_KINDS, providerById, type ConnectionKind } from '../domain/connections';
import { run } from './run';

const sealContext = (tenantId: string, kind: ConnectionKind) => `property-connection:${tenantId}:${kind}`;

export type ConnectionState = { kind: ConnectionKind; provider: string; mode: 'sandbox' | 'live'; hint: string | null; status: 'saved' | 'connected' | 'error'; lastError: string | null; updatedAt: string };

export function listConnections(db: Db, tenantId: string): Promise<ConnectionState[]> {
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<ConnectionState>(sql`
    select kind, provider, mode, hint, status, last_error as "lastError", to_char(updated_at, 'YYYY-MM-DD') as "updatedAt" from property.connections order by kind`)));
}

const saveSchema = z.object({
  kind: z.enum(CONNECTION_KINDS),
  provider: z.string().min(1),
  mode: z.enum(['sandbox', 'live']),
  fields: z.record(z.string(), z.string().trim().max(500)),
});

/** Save (or replace) the keys for one kind. Every field the provider asks for is required. */
export function saveConnection(db: Db, tenantId: string, actor: Actor, input: z.input<typeof saveSchema>) {
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    const c = saveSchema.parse(input);
    const p = providerById(c.provider);
    if (!p || p.kind !== c.kind) throw new OrgError('Choose a provider from the list.', 'invalid');
    const missing = p.fields.filter((f) => !c.fields[f.key]);
    if (missing.length) throw new OrgError(`Enter ${missing.map((f) => f.label.toLowerCase()).join(' and ')}.`, 'invalid');
    const values = Object.fromEntries(p.fields.map((f) => [f.key, c.fields[f.key]!]));
    const firstSecret = p.fields.find((f) => f.secret);
    const hint = firstSecret ? `…${values[firstSecret.key]!.slice(-4)}` : null;
    await tx.execute(sql`insert into property.connections (tenant_id, kind, provider, mode, credentials_enc, hint, status, last_error, updated_by)
      values (${tenantId}, ${c.kind}, ${p.id}, ${c.mode}, ${encryptSecret(JSON.stringify(values), undefined, sealContext(tenantId, c.kind))}, ${hint}, 'saved', null, ${actor.userId})
      on conflict (tenant_id, kind) do update set provider = excluded.provider, mode = excluded.mode, credentials_enc = excluded.credentials_enc, hint = excluded.hint,
        status = 'saved', last_error = null, updated_by = excluded.updated_by, updated_at = now()`);
    // The keys stay out of the audit log.
    await audit(tx, tenantId, actor, { type: 'workspace', id: tenantId }, 'connection.saved', { kind: c.kind, provider: p.id, mode: c.mode });
  });
}

export function removeConnection(db: Db, tenantId: string, actor: Actor, kind: ConnectionKind) {
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    const k = z.enum(CONNECTION_KINDS).parse(kind);
    const r = await tx.execute(sql`delete from property.connections where kind = ${k} returning provider`);
    if (!r.length) return false;
    await audit(tx, tenantId, actor, { type: 'workspace', id: tenantId }, 'connection.removed', { kind: k });
    return true;
  });
}

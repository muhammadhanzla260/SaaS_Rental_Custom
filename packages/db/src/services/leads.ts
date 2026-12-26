import { sql } from 'drizzle-orm';
import { LEAD_STAGES, type LeadStage } from '@rental/core';
import { withTenant, type Db } from '../client';
import { localToday } from './clock';

/** Cards shown per column; the column count is always the full number. */
export const LEADS_PER_COLUMN = 50;

export type LeadCard = {
  customerId: string;
  name: string;
  email: string | null;
  phone: string | null;
  source: string | null;
  customerCreatedAt: string;
  stage: LeadStage;
  /** When the card last moved: the latest order's last change, or when the customer was added. */
  activityAt: string;
  order: {
    id: string; number: string; status: string; cancelOutcome: string | null; totalCents: number; paidCents: number;
    quoteExpiresOn: string | null; eventStartsAt: string; eventType: string | null; currency: string | null;
  } | null;
};

/**
 * The leads board: each customer in one column, decided by their latest events order (core leadStage; the CASE
 * below is the same rule, and the db test checks they agree). Order-less customers are "new". A member limited to
 * some locations cannot see orders elsewhere, so for them only customers with a visible order are shown (a
 * customer whose orders are all at another location would otherwise look new).
 */
export function listLeads(db: Db, tenantId: string, opts: { search?: string } = {}) {
  return withTenant(db, tenantId, async (tx) => {
    const q = (opts.search ?? '').trim().slice(0, 80);
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const search = q
      ? sql`and (c.display_name ilike ${like} or c.email::text ilike ${like} or c.phone ilike ${like} or o.number ilike ${like})`
      : sql``;
    const rows = await tx.execute<{
      customer_id: string; name: string; email: string | null; phone: string | null; source: string | null; customer_created_at: string;
      stage: LeadStage; activity_at: string; total: number;
      order_id: string | null; number: string | null; status: string | null; cancel_outcome: string | null; total_cents: string | null; paid_cents: string | null;
      quote_expires_on: string | null; event_starts_at: string | null; event_type: string | null; currency: string | null;
    }>(sql`
      with base as (
        select c.id customer_id, c.display_name name, c.email::text email, c.phone, c.source, c.created_at customer_created_at,
               o.id order_id, o.number, o.status, o.cancel_outcome, o.total_cents, o.paid_cents, o.quote_expires_on::text quote_expires_on,
               o.event_starts_at, o.event_type, o.currency,
               case
                 when o.id is null then 'new'
                 when o.status = 'quote_sent' then 'quote_sent'
                 when o.status = 'booked' then 'booked'
                 when o.status = 'completed' then 'completed'
                 when o.status = 'cancelled' and o.cancel_outcome = 'rain_check' then 'rain_check'
                 when o.status = 'cancelled' and o.cancel_outcome = 'refund' then 'refunded'
                 when o.status = 'cancelled' then 'cancelled'
                 else 'new'
               end stage,
               greatest(coalesce(o.updated_at, c.created_at), c.created_at) activity_at
        from customers c
        left join lateral (
          select * from orders o
          where o.tenant_id = c.tenant_id and o.customer_id = c.id and o.vertical = 'events'
          order by o.created_at desc limit 1
        ) o on true
        where c.tenant_id = ${tenantId}::uuid
          and (o.id is not null or (
            coalesce(current_setting('app.location_ids', true), '') = ''
            and not exists (select 1 from orders x where x.tenant_id = c.tenant_id and x.customer_id = c.id)
          ))
          ${search}
      ), ranked as (
        select base.*, row_number() over (partition by stage order by activity_at desc) n, count(*) over (partition by stage)::int total
        from base
      )
      select * from ranked where n <= ${LEADS_PER_COLUMN} order by stage, activity_at desc
    `);
    const today = await localToday(tx, tenantId);
    const columns = Object.fromEntries(LEAD_STAGES.map((s) => [s, { total: 0, cards: [] as LeadCard[] }])) as Record<LeadStage, { total: number; cards: LeadCard[] }>;
    for (const r of rows) {
      const col = columns[r.stage] ?? columns.new;
      col.total = r.total;
      col.cards.push({
        customerId: r.customer_id, name: r.name, email: r.email, phone: r.phone, source: r.source,
        customerCreatedAt: new Date(r.customer_created_at).toISOString(), stage: r.stage, activityAt: new Date(r.activity_at).toISOString(),
        order: r.order_id
          ? {
              id: r.order_id, number: r.number!, status: r.status!, cancelOutcome: r.cancel_outcome, totalCents: Number(r.total_cents ?? 0),
              paidCents: Number(r.paid_cents ?? 0), quoteExpiresOn: r.quote_expires_on,
              eventStartsAt: new Date(r.event_starts_at!).toISOString(), eventType: r.event_type, currency: r.currency,
            }
          : null,
      });
    }
    return { today, columns };
  });
}
export type LeadsBoard = Awaited<ReturnType<typeof listLeads>>;

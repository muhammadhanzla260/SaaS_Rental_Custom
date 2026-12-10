# Events-only parts of platform tables

These columns and database objects belong to the events product but live on platform tables, because they
were added before the three-apps split (docs/three-apps/plan.md, task S1-02). They stay where they are so the
live events database does not change.

- **Columns** are part of the platform baseline (`migrations/0000_platform_baseline.sql`), so every product
  database has them. Product code other than events must not read or write them. Each is dropped by a
  platform migration (expand/contract: add the replacement, move readers, then drop) once events no longer uses it.
- **Constraints and policies** that point at events tables are not in the platform baseline. In the events
  database they come from the events migration history (`packages/db/migrations`, 0000–0070).
  `mark-baseline` accepts exactly these as the difference between the events database and the baseline.
- **Until removal:** no platform migration may change or drop an object on this list.

## Columns (in the baseline; events or cars only)

| Table | Column | Used by | Removed when |
|-------|--------|---------|--------------|
| tenants | verticals | events/cars home switch, `app_user_tenants()` | S5-02 (after cars move out) |
| tenants | rollout_phase | events platform console | review at S1-09 |
| memberships | commission_rate, vehicle | events coaches and crew | moved to an events table after S1-09 |
| invitations | commission_rate, vehicle | events coaches and crew | moved to an events table after S1-09 |
| locations | loading_notes | events warehouse notes | moved to an events table after S1-09 |
| message_templates | attach_agreement | events rental agreement attachment | moved to an events setting after S1-09 |
| messages | order_id | events order messages | after S1-09 (a generic subject reference replaces it) |
| gateway_payments | order_id | events order payments | after S1-09 |
| issued_documents | order_id | events invoices | after S1-09 |
| ledger_entries | order_id | events order ledger | after S1-09 |

## Objects not in the baseline (events database only)

| Object | Kind |
|--------|------|
| messages_tenant_id_order_id_orders_tenant_id_id_fk | foreign key messages → orders |
| gateway_payments_tenant_id_order_id_fkey | foreign key gateway_payments → orders |
| issued_documents_tenant_id_order_id_fkey | foreign key issued_documents → orders |
| messages.messages_order_scope | RLS policy (calls `app_order_visible`) |
| gateway_payments.gateway_payments_order_scope | RLS policy (calls `app_order_visible`) |
| issued_documents.issued_documents_order_scope | RLS policy (calls `app_order_visible`) |
| ledger_entries.ledger_entries_order_scope | RLS policy (calls `app_order_visible`) |

## Platform tables events still owns in practice

`gateway_payments.order_id` and `issued_documents.order_id` are `NOT NULL`, so another product cannot write
rows to these two tables until the order link is generalised (after S1-09). Property keeps its own payment
and trust tables in its own schema until then.

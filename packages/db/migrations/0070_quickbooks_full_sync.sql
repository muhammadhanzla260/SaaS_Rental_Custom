-- QuickBooks full sync (additive only). Rent Hatch sets QuickBooks up on connect and keeps every record in step:
--  * accounting_outbox: what changed and still has to be sent, filled by triggers (replaces "changed in the last hour");
--  * a per-workspace lease so "Sync now", a backfill and the worker never send the same thing twice;
--  * more kinds of links (products as items, credit memos, gift card sales, the $0 payments that apply credits).
ALTER TABLE accounting_connections ADD COLUMN IF NOT EXISTS sync_lock_until timestamptz;
--> statement-breakpoint
ALTER TABLE accounting_links DROP CONSTRAINT IF EXISTS accounting_links_entity;
--> statement-breakpoint
ALTER TABLE accounting_links ADD CONSTRAINT accounting_links_entity CHECK (entity IN (
  'customer','item','invoice','payment','refund','account','product','category','credit_memo','sales_receipt','apply_payment','setup'));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS accounting_outbox (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  provider text NOT NULL DEFAULT 'quickbooks',
  -- customer, product, order, payment, refund, gift_card
  entity text NOT NULL,
  local_id text NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT accounting_outbox_entity CHECK (entity IN ('customer','product','order','payment','refund','gift_card')),
  CONSTRAINT accounting_outbox_error CHECK (last_error IS NULL OR length(last_error) <= 2000)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS accounting_outbox_once ON accounting_outbox (tenant_id, provider, entity, local_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS accounting_outbox_due ON accounting_outbox (tenant_id, next_attempt_at);
--> statement-breakpoint
SELECT app_enable_tenant_rls('accounting_outbox'::regclass);
--> statement-breakpoint
-- Queue a record for QuickBooks, only for workspaces with a QuickBooks connection. A change while the record is
-- already queued just moves it to "now" (and clears a back-off), so it is sent once with its latest data.
CREATE OR REPLACE FUNCTION app_accounting_queue(p_tenant uuid, p_entity text, p_local text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO accounting_outbox (tenant_id, entity, local_id)
  SELECT p_tenant, p_entity, p_local
  WHERE p_local IS NOT NULL
    AND EXISTS (SELECT 1 FROM accounting_connections c WHERE c.tenant_id = p_tenant AND c.provider = 'quickbooks' AND c.status <> 'disconnected')
  ON CONFLICT (tenant_id, provider, entity, local_id)
  DO UPDATE SET queued_at = now(), next_attempt_at = now(), attempts = 0, last_error = NULL;
$$;
--> statement-breakpoint
-- One trigger function for every table QuickBooks cares about. It never blocks the change itself: a problem here
-- is a warning, and the nightly check (or "Send past records") picks the record up later.
CREATE OR REPLACE FUNCTION app_accounting_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  BEGIN
    IF TG_TABLE_NAME = 'customers' THEN
      PERFORM app_accounting_queue(r.tenant_id, 'customer', r.id::text);
    ELSIF TG_TABLE_NAME = 'customer_addresses' THEN
      PERFORM app_accounting_queue(r.tenant_id, 'customer', r.customer_id::text);
    ELSIF TG_TABLE_NAME = 'products' THEN
      PERFORM app_accounting_queue(r.tenant_id, 'product', r.id::text);
    ELSIF TG_TABLE_NAME = 'orders' THEN
      PERFORM app_accounting_queue(r.tenant_id, 'order', r.id::text);
    ELSIF TG_TABLE_NAME IN ('order_lines', 'credit_applications') THEN
      PERFORM app_accounting_queue(r.tenant_id, 'order', r.order_id::text);
    ELSIF TG_TABLE_NAME = 'payments' THEN
      PERFORM app_accounting_queue(r.tenant_id, 'payment', r.id::text);
      PERFORM app_accounting_queue(r.tenant_id, 'order', r.order_id::text);
    ELSIF TG_TABLE_NAME = 'refunds' THEN
      PERFORM app_accounting_queue(r.tenant_id, 'refund', r.id::text);
      PERFORM app_accounting_queue(r.tenant_id, 'order', r.order_id::text);
    ELSIF TG_TABLE_NAME = 'gift_cards' THEN
      PERFORM app_accounting_queue(r.tenant_id, 'gift_card', r.id::text);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'accounting queue skipped (%): %', TG_TABLE_NAME, SQLERRM;
  END;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_accounting_queue(uuid, text, text), app_accounting_changed() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS accounting_changed ON customers;
--> statement-breakpoint
CREATE TRIGGER accounting_changed AFTER INSERT OR UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION app_accounting_changed();
--> statement-breakpoint
DROP TRIGGER IF EXISTS accounting_changed ON customer_addresses;
--> statement-breakpoint
CREATE TRIGGER accounting_changed AFTER INSERT OR UPDATE OR DELETE ON customer_addresses FOR EACH ROW EXECUTE FUNCTION app_accounting_changed();
--> statement-breakpoint
DROP TRIGGER IF EXISTS accounting_changed ON products;
--> statement-breakpoint
CREATE TRIGGER accounting_changed AFTER INSERT OR UPDATE ON products FOR EACH ROW EXECUTE FUNCTION app_accounting_changed();
--> statement-breakpoint
DROP TRIGGER IF EXISTS accounting_changed ON orders;
--> statement-breakpoint
CREATE TRIGGER accounting_changed AFTER INSERT OR UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION app_accounting_changed();
--> statement-breakpoint
DROP TRIGGER IF EXISTS accounting_changed ON order_lines;
--> statement-breakpoint
CREATE TRIGGER accounting_changed AFTER INSERT OR UPDATE OR DELETE ON order_lines FOR EACH ROW EXECUTE FUNCTION app_accounting_changed();
--> statement-breakpoint
DROP TRIGGER IF EXISTS accounting_changed ON credit_applications;
--> statement-breakpoint
CREATE TRIGGER accounting_changed AFTER INSERT OR UPDATE OR DELETE ON credit_applications FOR EACH ROW EXECUTE FUNCTION app_accounting_changed();
--> statement-breakpoint
DROP TRIGGER IF EXISTS accounting_changed ON payments;
--> statement-breakpoint
CREATE TRIGGER accounting_changed AFTER INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION app_accounting_changed();
--> statement-breakpoint
DROP TRIGGER IF EXISTS accounting_changed ON refunds;
--> statement-breakpoint
CREATE TRIGGER accounting_changed AFTER INSERT OR UPDATE ON refunds FOR EACH ROW EXECUTE FUNCTION app_accounting_changed();
--> statement-breakpoint
DROP TRIGGER IF EXISTS accounting_changed ON gift_cards;
--> statement-breakpoint
CREATE TRIGGER accounting_changed AFTER INSERT OR UPDATE ON gift_cards FOR EACH ROW EXECUTE FUNCTION app_accounting_changed();

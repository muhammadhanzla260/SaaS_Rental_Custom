-- C3: money on the shared commerce context (any vertical, any gateway, any currency).
-- Amounts are minor units of the row's currency (OMR has 3 decimals).

-- 1. Payments through the gateway port (charges and holds), and their refunds.
CREATE TABLE gateway_payments (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  gateway text NOT NULL,
  purpose text NOT NULL,
  method text NOT NULL,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  amount bigint NOT NULL,
  captured bigint NOT NULL DEFAULT 0,
  refunded bigint NOT NULL DEFAULT 0,
  currency text NOT NULL,
  gateway_ref text,
  idempotency_key text NOT NULL,
  card_brand text,
  card_last4 text,
  card_country text,
  three_ds text,
  hold_expires_at timestamptz,
  release_after date,
  receipt_number text,
  failure_reason text,
  created_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT gateway_payments_purpose CHECK (purpose IN ('rental','deposit','extension','damage','tolls','fines','fees','other')),
  CONSTRAINT gateway_payments_method CHECK (method IN ('card','cash','bank_transfer','broker','corporate')),
  CONSTRAINT gateway_payments_kind CHECK (kind IN ('charge','hold')),
  CONSTRAINT gateway_payments_status CHECK (status IN ('pending','requires_action','authorized','succeeded','voided','refunded','partially_refunded','failed')),
  CONSTRAINT gateway_payments_amounts CHECK (amount > 0 AND captured >= 0 AND refunded >= 0 AND captured <= amount AND refunded <= captured),
  CONSTRAINT gateway_payments_currency CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT gateway_payments_card_last4 CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX gateway_payments_idempotency ON gateway_payments (tenant_id, idempotency_key);
--> statement-breakpoint
CREATE UNIQUE INDEX gateway_payments_ref ON gateway_payments (gateway, gateway_ref) WHERE gateway_ref IS NOT NULL;
--> statement-breakpoint
CREATE INDEX gateway_payments_order ON gateway_payments (tenant_id, order_id);
--> statement-breakpoint
CREATE INDEX gateway_payments_release ON gateway_payments (release_after) WHERE purpose = 'deposit' AND status IN ('authorized','succeeded','partially_refunded');
--> statement-breakpoint
SELECT app_enable_tenant_rls('gateway_payments'::regclass);
--> statement-breakpoint
CREATE TABLE gateway_refunds (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  currency text NOT NULL,
  reason text NOT NULL,
  gateway_refund_ref text,
  idempotency_key text NOT NULL,
  created_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES gateway_payments (tenant_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX gateway_refunds_idempotency ON gateway_refunds (tenant_id, idempotency_key);
--> statement-breakpoint
SELECT app_enable_tenant_rls('gateway_refunds'::regclass);
--> statement-breakpoint

-- 2. Ledger (double-entry lite). Append-only for the app; every entry group must balance per currency.
CREATE TABLE ledger_entries (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  entry_group uuid NOT NULL,
  order_id uuid,
  account text NOT NULL,
  debit bigint NOT NULL DEFAULT 0,
  credit bigint NOT NULL DEFAULT 0,
  currency text NOT NULL,
  memo text NOT NULL,
  source_type text NOT NULL,
  source_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT ledger_one_side CHECK (debit >= 0 AND credit >= 0 AND ((debit = 0) <> (credit = 0))),
  CONSTRAINT ledger_account CHECK (account IN ('cash:gateway','cash:till','cash:bank','receivable:customer','receivable:company','receivable:broker','receivable:insurer','revenue:rental','revenue:fees','revenue:damage','tax:vat_payable','liability:deposit','liability:customer_credit','passthrough:fines','passthrough:tolls')),
  CONSTRAINT ledger_currency CHECK (currency ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE INDEX ledger_entries_order ON ledger_entries (tenant_id, order_id, seq);
--> statement-breakpoint
CREATE INDEX ledger_entries_group ON ledger_entries (tenant_id, entry_group);
--> statement-breakpoint
SELECT app_enable_tenant_rls('ledger_entries'::regclass);
--> statement-breakpoint
REVOKE UPDATE, DELETE ON ledger_entries FROM rental_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_ledger_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_bad record;
BEGIN
  SELECT currency, sum(debit) d, sum(credit) c INTO v_bad FROM ledger_entries
    WHERE tenant_id = NEW.tenant_id AND entry_group = NEW.entry_group
    GROUP BY currency HAVING sum(debit) <> sum(credit) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Ledger entry group % does not balance (% debit % vs credit %)', NEW.entry_group, v_bad.currency, v_bad.d, v_bad.c USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_balanced AFTER INSERT ON ledger_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_ledger_balanced();
--> statement-breakpoint

-- 3. Webhook events from gateways: stored once per (provider, event id), so a replay changes nothing.
--    Not tenant data until matched to a payment: the app reaches it only through these functions.
CREATE TABLE webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  event_id text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL,
  tenant_id uuid,
  processed_at timestamptz,
  result text,
  CONSTRAINT webhook_events_payload_size CHECK (pg_column_size(payload) <= 65536)
);
--> statement-breakpoint
CREATE UNIQUE INDEX webhook_events_once ON webhook_events (provider, event_id);
--> statement-breakpoint
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_webhook_record(p_provider text, p_event_id text, p_payload jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO webhook_events (provider, event_id, payload) VALUES (p_provider, p_event_id, p_payload)
    ON CONFLICT (provider, event_id) DO NOTHING RETURNING id INTO v_id;
  RETURN v_id IS NOT NULL;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_webhook_mark(p_provider text, p_event_id text, p_tenant uuid, p_result text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE webhook_events SET tenant_id = p_tenant, processed_at = now(), result = left(p_result, 500)
  WHERE provider = p_provider AND event_id = p_event_id;
$$;
--> statement-breakpoint
-- Which workspace owns a gateway payment (webhooks arrive without a workspace).
CREATE OR REPLACE FUNCTION app_payment_tenant(p_gateway text, p_ref text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT tenant_id FROM gateway_payments WHERE gateway = p_gateway AND gateway_ref = p_ref LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_webhook_record(text, text, jsonb), app_webhook_mark(text, text, uuid, text), app_payment_tenant(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_webhook_record(text, text, jsonb), app_webhook_mark(text, text, uuid, text), app_payment_tenant(text, text) TO rental_app;
--> statement-breakpoint

-- 4. Issued documents: tax invoices, credit notes and receipts. Never changed once issued
--    (corrections are credit notes); the database refuses updates and deletes.
CREATE TABLE issued_documents (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  number text NOT NULL,
  kind text NOT NULL,
  order_id uuid NOT NULL,
  corrects_id uuid,
  payment_id uuid,
  issued_at timestamptz NOT NULL DEFAULT now(),
  currency text NOT NULL,
  seller jsonb NOT NULL,
  buyer jsonb NOT NULL,
  lines jsonb NOT NULL,
  net bigint NOT NULL,
  tax bigint NOT NULL,
  gross bigint NOT NULL,
  tax_rate_bp integer NOT NULL DEFAULT 0,
  prices_include_tax boolean NOT NULL DEFAULT false,
  content_hash text NOT NULL,
  created_by_user_id text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, corrects_id) REFERENCES issued_documents (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, payment_id) REFERENCES gateway_payments (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT issued_documents_kind CHECK (kind IN ('tax_invoice','credit_note','receipt')),
  CONSTRAINT issued_documents_credit CHECK (kind <> 'credit_note' OR corrects_id IS NOT NULL),
  CONSTRAINT issued_documents_totals CHECK (net + tax = gross)
);
--> statement-breakpoint
CREATE UNIQUE INDEX issued_documents_number ON issued_documents (tenant_id, kind, number);
--> statement-breakpoint
CREATE INDEX issued_documents_order ON issued_documents (tenant_id, order_id, issued_at);
--> statement-breakpoint
SELECT app_enable_tenant_rls('issued_documents'::regclass);
--> statement-breakpoint
REVOKE UPDATE, DELETE ON issued_documents FROM rental_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_issued_documents_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Issued documents cannot be changed or deleted; issue a credit note instead' USING ERRCODE = 'check_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER issued_documents_no_change BEFORE UPDATE OR DELETE ON issued_documents FOR EACH ROW EXECUTE FUNCTION app_issued_documents_immutable();

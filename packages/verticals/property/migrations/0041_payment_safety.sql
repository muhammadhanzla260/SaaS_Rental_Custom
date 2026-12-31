-- Money that goes back after it arrived (refunds, chargebacks) and payments that need a person to look.
-- Additive: two new tables, and how much of a tenant's payment was given back.
ALTER TABLE property.receipts ADD COLUMN refunded_minor bigint NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE property.receipts ADD CONSTRAINT receipts_refunded CHECK (refunded_minor >= 0 AND refunded_minor <= amount_minor) NOT VALID;
--> statement-breakpoint
ALTER TABLE property.receipts VALIDATE CONSTRAINT receipts_refunded;
--> statement-breakpoint
GRANT UPDATE (refunded_minor) ON property.receipts TO rental_app;
--> statement-breakpoint
-- Same rule as before, with money given back no longer there to pay anything.
CREATE OR REPLACE FUNCTION property.allocation_limits() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r property.receipts; c property.charges;
BEGIN
  SELECT * INTO r FROM property.receipts WHERE tenant_id = NEW.tenant_id AND id = NEW.receipt_id FOR UPDATE;
  SELECT * INTO c FROM property.charges WHERE tenant_id = NEW.tenant_id AND id = NEW.charge_id FOR UPDATE;
  IF r.lease_id <> c.lease_id OR r.status = 'returned'
     OR (SELECT coalesce(sum(amount_minor), 0) FROM property.allocations WHERE tenant_id = NEW.tenant_id AND receipt_id = r.id AND reversed_at IS NULL) > r.amount_minor - r.refunded_minor
     OR (SELECT coalesce(sum(amount_minor), 0) FROM property.allocations WHERE tenant_id = NEW.tenant_id AND charge_id = c.id AND reversed_at IS NULL) > c.amount_minor THEN
    RAISE EXCEPTION 'ALLOCATION: more than was received or owed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TABLE property.payment_takebacks (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('refund','dispute')),
  source text NOT NULL CHECK (source IN ('rent','owner','application_fee')),
  payment_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('test','stripe')),
  provider_ref text CHECK (length(provider_ref) <= 120),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  -- What really left the books: never more than was left of the payment.
  taken_minor bigint NOT NULL DEFAULT 0 CHECK (taken_minor >= 0),
  status text NOT NULL CHECK (status IN ('sending','pending','done','failed','warning','open','won','lost')),
  reason text CHECK (length(reason) <= 300),
  note text CHECK (length(note) <= 500),
  due_by timestamptz,
  made_by text NOT NULL,
  journal_entry_id uuid,
  put_back_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, provider, provider_ref)
);
--> statement-breakpoint
CREATE INDEX payment_takebacks_payment ON property.payment_takebacks (tenant_id, source, payment_id);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.payment_takebacks'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.payment_takebacks'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.payment_takebacks FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.payment_takebacks TO rental_app;
--> statement-breakpoint
GRANT UPDATE (provider_ref, status, reason, note, due_by, taken_minor, journal_entry_id, put_back_at, updated_at) ON property.payment_takebacks TO rental_app;
--> statement-breakpoint
CREATE TRIGGER payment_takeback_no_delete BEFORE DELETE ON property.payment_takebacks FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
CREATE TABLE property.payment_issues (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('unmatched','mismatch','stuck','refund_failed','unsent')),
  ref text NOT NULL CHECK (length(ref) <= 120),
  what text NOT NULL CHECK (length(what) <= 500),
  amount_minor bigint,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  note text CHECK (length(note) <= 500),
  resolved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, kind, ref)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.payment_issues'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.payment_issues'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.payment_issues FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.payment_issues TO rental_app;
--> statement-breakpoint
GRANT UPDATE (status, note, resolved_by, resolved_at) ON property.payment_issues TO rental_app;
--> statement-breakpoint
CREATE TRIGGER payment_issue_no_delete BEFORE DELETE ON property.payment_issues FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- Money we sent that came back (or never left): an owner payout, a vendor payment, a deposit refund.
CREATE TABLE property.money_out_returns (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('payout','vendor','deposit')),
  item_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  reason text NOT NULL CHECK (reason IN ('bad_account','lost_check','not_sent','other')),
  note text NOT NULL CHECK (length(note) BETWEEN 3 AND 300),
  returned_by text NOT NULL,
  returned_at timestamptz NOT NULL DEFAULT now(),
  journal_entry_id uuid NOT NULL,
  -- Deposit refunds only: payouts and vendor payments are paid again in a new batch.
  resent_by text,
  resent_at timestamptz,
  resend_entry_id uuid,
  PRIMARY KEY (tenant_id, id),
  CHECK (resent_by IS NULL OR resent_by <> returned_by)
);
--> statement-breakpoint
CREATE UNIQUE INDEX money_out_returns_one_open ON property.money_out_returns (tenant_id, kind, item_id) WHERE resent_at IS NULL;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.money_out_returns'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.money_out_returns'::regclass);
--> statement-breakpoint
-- An owner sees that their own payout came back.
SELECT app_enable_portal_read('property.money_out_returns'::regclass, $r$kind = 'payout' AND EXISTS (SELECT 1 FROM property.payout_items i WHERE i.tenant_id = money_out_returns.tenant_id AND i.id = money_out_returns.item_id AND i.owner_party_id = public.app_portal_owner())$r$);
--> statement-breakpoint
REVOKE ALL ON property.money_out_returns FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.money_out_returns TO rental_app;
--> statement-breakpoint
GRANT UPDATE (resent_by, resent_at, resend_entry_id) ON property.money_out_returns TO rental_app;
--> statement-breakpoint
CREATE TRIGGER money_out_return_no_delete BEFORE DELETE ON property.money_out_returns FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- A paid bill is final, unless the payment came back: then it is owed again, unchanged.
CREATE OR REPLACE FUNCTION property.vendor_bill_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'paid' AND NEW.status = 'open' AND (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status')
     AND EXISTS (SELECT 1 FROM property.vendor_payment_items i WHERE i.tenant_id = OLD.tenant_id AND i.bill_id = OLD.id AND i.journal_entry_id IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM property.vendor_payment_items i WHERE i.tenant_id = OLD.tenant_id AND i.bill_id = OLD.id AND i.journal_entry_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM property.money_out_returns m WHERE m.tenant_id = i.tenant_id AND m.kind = 'vendor' AND m.item_id = i.id)) THEN
    RETURN NEW;
  END IF;
  IF OLD.status IN ('paid','void') THEN RAISE EXCEPTION 'BILL_FINAL: a paid or void bill cannot change' USING ERRCODE = 'check_violation'; END IF;
  IF OLD.status = 'in_batch' AND (NEW.amount_minor <> OLD.amount_minor OR NEW.markup_minor <> OLD.markup_minor OR NEW.vendor_party_id <> OLD.vendor_party_id OR NEW.property_id <> OLD.property_id) THEN
    RAISE EXCEPTION 'BILL_IN_BATCH: void the payment batch first' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- When the fee is paid online, paying it is the last step of applying: until then the application is not finished.
ALTER TABLE property.applications ADD COLUMN completed_at timestamptz;
--> statement-breakpoint
UPDATE property.applications SET completed_at = created_at;
--> statement-breakpoint
GRANT UPDATE (completed_at) ON property.applications TO rental_app;

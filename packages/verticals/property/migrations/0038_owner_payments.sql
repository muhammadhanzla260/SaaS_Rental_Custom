-- Owners pay what was asked of them (the repair reserve, a repair) online from their portal, through the
-- same processor as rent. Each payment from start to finish; the processor's reference ties webhooks to it.
-- Additive: one new table, and an owner's money may now also arrive by card.
ALTER TABLE property.owner_contributions DROP CONSTRAINT owner_contributions_received_method_check;
--> statement-breakpoint
ALTER TABLE property.owner_contributions ADD CONSTRAINT owner_contributions_received_method_check CHECK (received_method IN ('check','transfer_in','ach','card','money_order','cashiers_check'));
--> statement-breakpoint
CREATE TABLE property.owner_payments (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  contribution_id uuid NOT NULL,
  party_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('test','stripe')),
  ref text NOT NULL CHECK (length(ref) <= 100),
  provider_ref text CHECK (length(provider_ref) <= 120),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  status text NOT NULL DEFAULT 'started' CHECK (status IN ('started','pending','settled','returned','failed','cancelled')),
  journal_entry_id uuid,
  clear_entry_id uuid,
  failure text CHECK (length(failure) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, provider, ref),
  FOREIGN KEY (tenant_id, contribution_id) REFERENCES property.owner_contributions (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.customers (tenant_id, id)
);
--> statement-breakpoint
-- One open checkout per request: pressing Pay twice opens the same one.
CREATE UNIQUE INDEX owner_payments_one_started ON property.owner_payments (tenant_id, contribution_id) WHERE status = 'started';
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.owner_payments'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.owner_payments'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.owner_payments FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.owner_payments TO rental_app;
--> statement-breakpoint
GRANT UPDATE (status, provider_ref, journal_entry_id, clear_entry_id, failure, updated_at) ON property.owner_payments TO rental_app;
--> statement-breakpoint
CREATE TRIGGER owner_payment_no_delete BEFORE DELETE ON property.owner_payments FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();

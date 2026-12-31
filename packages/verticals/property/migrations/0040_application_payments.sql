-- Applicants pay the application fee online, when they apply or later, through the same processor as rent.
-- Additive: one new table. The fee is the company's own money, so it is booked only once it has arrived.
CREATE TABLE property.application_payments (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL,
  party_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('test','stripe')),
  ref text NOT NULL CHECK (length(ref) <= 100),
  provider_ref text CHECK (length(provider_ref) <= 120),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  status text NOT NULL DEFAULT 'started' CHECK (status IN ('started','pending','settled','returned','cancelled')),
  journal_entry_id uuid,
  failure text CHECK (length(failure) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, provider, ref),
  FOREIGN KEY (tenant_id, application_id) REFERENCES property.applications (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.customers (tenant_id, id)
);
--> statement-breakpoint
-- One payment at a time per application: pressing Pay twice opens the same one.
CREATE UNIQUE INDEX application_payments_one_open ON property.application_payments (tenant_id, application_id) WHERE status IN ('started','pending');
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.application_payments'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.application_payments'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.application_payments FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.application_payments TO rental_app;
--> statement-breakpoint
GRANT UPDATE (status, provider_ref, journal_entry_id, failure, updated_at) ON property.application_payments TO rental_app;
--> statement-breakpoint
CREATE TRIGGER application_payment_no_delete BEFORE DELETE ON property.application_payments FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();

-- Stripe as the real rent processor (sandbox first). Additive: the gateway row may now name Stripe,
-- whose keys live sealed in property.connections (so the gateway row keeps no secret of its own), a
-- request remembers Stripe's own id for its payment, and each tenant gets one Stripe customer.
ALTER TABLE property.payment_gateways DROP CONSTRAINT payment_gateways_provider_check;
--> statement-breakpoint
ALTER TABLE property.payment_gateways ADD CONSTRAINT payment_gateways_provider_check CHECK (provider IN ('test','stripe'));
--> statement-breakpoint
ALTER TABLE property.payment_gateways ALTER COLUMN secret_enc DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE property.payment_gateways ADD CONSTRAINT payment_gateways_secret_check CHECK (provider <> 'test' OR secret_enc IS NOT NULL);
--> statement-breakpoint
ALTER TABLE property.payment_requests ADD COLUMN provider_ref text CHECK (length(provider_ref) <= 120);
--> statement-breakpoint
GRANT UPDATE (provider_ref) ON property.payment_requests TO rental_app;
--> statement-breakpoint
CREATE TABLE property.stripe_customers (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  party_id uuid NOT NULL,
  customer_id text NOT NULL CHECK (customer_id ~ '^cus_[A-Za-z0-9]+$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, party_id),
  UNIQUE (tenant_id, customer_id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.stripe_customers'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.stripe_customers'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.stripe_customers FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.stripe_customers TO rental_app;

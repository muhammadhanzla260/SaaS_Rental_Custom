-- PM0-01 (docs/property/data-model.md section 2.1): shared platform additions start here. A party (the
-- existing customers table) can hold several roles: owner, tenant, vendor, applicant and so on. The
-- ledger's per-party balances check these roles. Also the verified phone: the "known number" used to
-- call someone back before their payout details change. Additive; safe on the live database.
CREATE SCHEMA IF NOT EXISTS platform;
--> statement-breakpoint
GRANT USAGE ON SCHEMA platform TO rental_app;
--> statement-breakpoint
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE platform.party_roles (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  party_id uuid NOT NULL,
  role text NOT NULL,
  since timestamptz NOT NULL DEFAULT now(),
  until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL DEFAULT 'system',
  PRIMARY KEY (tenant_id, party_id, role),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.customers (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT party_roles_role CHECK (role IN ('customer','owner','tenant','applicant','vendor','occupant','guarantor','hoa','emergency_contact')),
  CONSTRAINT party_roles_period CHECK (until IS NULL OR until >= since)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.party_roles'::regclass);
--> statement-breakpoint
-- A role is ended (until), never deleted: ledger history refers to it.
GRANT SELECT, INSERT, UPDATE ON platform.party_roles TO rental_app;
--> statement-breakpoint
ALTER TABLE public.customers
  ADD COLUMN verified_phone text,
  ADD COLUMN verified_phone_at timestamptz,
  ADD COLUMN verified_phone_by text;
--> statement-breakpoint
ALTER TABLE public.customers ADD CONSTRAINT customers_verified_phone CHECK (
  num_nonnulls(verified_phone, verified_phone_at, verified_phone_by) IN (0, 3)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE public.customers VALIDATE CONSTRAINT customers_verified_phone;
--> statement-breakpoint
INSERT INTO platform.party_roles (tenant_id, party_id, role, since)
SELECT tenant_id, id, 'customer', created_at FROM public.customers
ON CONFLICT DO NOTHING;

-- Property vertical, first slice (data-model sections 4.1, 4.2, 4.4, 4.5): just enough to take rent into
-- the trust ledger. Only the columns this slice uses; later tasks add the rest. Portal policies arrive
-- with PM0-02 (no owner or tenant logins exist yet). New schema and tables; safe on the live database.
CREATE SCHEMA IF NOT EXISTS property;
--> statement-breakpoint
GRANT USAGE ON SCHEMA property TO rental_app;
--> statement-breakpoint
CREATE TABLE property.properties (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  code text NOT NULL,
  name text NOT NULL,
  line1 text NOT NULL,
  city text NOT NULL,
  region char(2) NOT NULL,
  year_built smallint CHECK (year_built BETWEEN 1600 AND 2100),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('prospect','onboarding','active','offboarding','inactive','archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.properties'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.properties TO rental_app;
--> statement-breakpoint
CREATE TABLE property.units (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL,
  label text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, id, property_id),
  UNIQUE (tenant_id, property_id, label),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property.properties (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.units'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.units TO rental_app;
--> statement-breakpoint
CREATE TABLE property.ownership_sets (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL,
  effective daterange NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property.properties (tenant_id, id),
  EXCLUDE USING gist (tenant_id WITH =, property_id WITH =, effective WITH &&)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.ownership_sets'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.ownership_sets TO rental_app;
--> statement-breakpoint
CREATE TABLE property.ownership_shares (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  ownership_set_id uuid NOT NULL,
  owner_party_id uuid NOT NULL,
  share_bp integer NOT NULL CHECK (share_bp BETWEEN 1 AND 10000),
  PRIMARY KEY (tenant_id, ownership_set_id, owner_party_id),
  FOREIGN KEY (tenant_id, ownership_set_id) REFERENCES property.ownership_sets (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_party_id) REFERENCES public.customers (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.ownership_shares'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON property.ownership_shares TO rental_app;
--> statement-breakpoint
CREATE FUNCTION property.shares_total() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT sum(share_bp) FROM property.ownership_shares WHERE tenant_id = NEW.tenant_id AND ownership_set_id = NEW.ownership_set_id) <> 10000 THEN
    RAISE EXCEPTION 'SHARES: ownership shares must total 100 percent' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ownership_shares_total AFTER INSERT ON property.ownership_shares
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION property.shares_total();
--> statement-breakpoint
CREATE TABLE property.management_agreements (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL,
  term daterange NOT NULL,
  management_bp integer NOT NULL CHECK (management_bp BETWEEN 0 AND 10000),
  minimum_minor bigint NOT NULL DEFAULT 0 CHECK (minimum_minor >= 0),
  reserve_target_minor bigint NOT NULL DEFAULT 0 CHECK (reserve_target_minor >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','terminated')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property.properties (tenant_id, id),
  EXCLUDE USING gist (tenant_id WITH =, property_id WITH =, term WITH &&) WHERE (status = 'active')
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.management_agreements'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON property.management_agreements TO rental_app;
--> statement-breakpoint
CREATE TABLE property.leases (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  number text NOT NULL,
  unit_id uuid NOT NULL,
  property_id uuid NOT NULL,
  tenant_party_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','ended','cancelled')),
  occupancy daterange NOT NULL,
  rent_minor bigint NOT NULL CHECK (rent_minor > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, unit_id, property_id) REFERENCES property.units (tenant_id, id, property_id),
  FOREIGN KEY (tenant_id, tenant_party_id) REFERENCES public.customers (tenant_id, id),
  CONSTRAINT leases_one_occupant_at_a_time EXCLUDE USING gist (tenant_id WITH =, unit_id WITH =, occupancy WITH &&) WHERE (status = 'active')
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.leases'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.leases TO rental_app;
--> statement-breakpoint
CREATE TABLE property.charges (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  lease_id uuid NOT NULL,
  code text NOT NULL CHECK (code IN ('rent','deposit')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  due_on date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, lease_id, code, due_on),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES property.leases (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.charges'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON property.charges TO rental_app;
--> statement-breakpoint
CREATE TABLE property.receipts (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  lease_id uuid NOT NULL,
  method text NOT NULL CHECK (method IN ('ach','check','money_order','cashiers_check','transfer_in')),
  source text NOT NULL CHECK (source IN ('manual','processor')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  received_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','cleared','returned')),
  cleared_at timestamptz,
  returned_at timestamptz,
  return_code text,
  gateway text,
  gateway_ref text,
  idempotency_key text NOT NULL,
  journal_entry_id uuid,
  clear_entry_id uuid,
  recorded_by text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, gateway, gateway_ref),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES property.leases (tenant_id, id),
  CHECK ((source = 'processor') = (gateway IS NOT NULL AND gateway_ref IS NOT NULL))
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.receipts'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON property.receipts TO rental_app;
--> statement-breakpoint
GRANT UPDATE (status, cleared_at, returned_at, return_code, journal_entry_id, clear_entry_id) ON property.receipts TO rental_app;
--> statement-breakpoint
CREATE TABLE property.allocations (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL,
  charge_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  journal_entry_id uuid,
  reversed_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES property.receipts (tenant_id, id),
  FOREIGN KEY (tenant_id, charge_id) REFERENCES property.charges (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.allocations'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON property.allocations TO rental_app;
--> statement-breakpoint
GRANT UPDATE (journal_entry_id, reversed_at) ON property.allocations TO rental_app;
--> statement-breakpoint
-- Invariant I12: never allocate more than was received or than is owed. Locks both rows first.
-- Runs as the owner because the app may not lock a charge; the insert itself already passed tenant RLS.
CREATE FUNCTION property.allocation_limits() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r property.receipts; c property.charges;
BEGIN
  SELECT * INTO r FROM property.receipts WHERE tenant_id = NEW.tenant_id AND id = NEW.receipt_id FOR UPDATE;
  SELECT * INTO c FROM property.charges WHERE tenant_id = NEW.tenant_id AND id = NEW.charge_id FOR UPDATE;
  IF r.lease_id <> c.lease_id OR r.status = 'returned'
     OR (SELECT sum(amount_minor) FROM property.allocations WHERE tenant_id = NEW.tenant_id AND receipt_id = r.id AND reversed_at IS NULL) > r.amount_minor
     OR (SELECT sum(amount_minor) FROM property.allocations WHERE tenant_id = NEW.tenant_id AND charge_id = c.id AND reversed_at IS NULL) > c.amount_minor THEN
    RAISE EXCEPTION 'ALLOCATION: more than was received or owed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER allocations_limits AFTER INSERT ON property.allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION property.allocation_limits();

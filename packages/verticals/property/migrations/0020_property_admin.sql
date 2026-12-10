-- Property admin: the management fee menu (percent, flat, flat plus percent, greater of), renewal
-- assignee, custom fields, a log of data imports, a books lock date, and the four-year records rule
-- (a workspace that has kept trust records in the last four years cannot be purged). Additive.
ALTER TABLE property.management_agreements
  ADD COLUMN fee_mode text NOT NULL DEFAULT 'percent' CHECK (fee_mode IN ('percent','flat','flat_plus_percent','greater_of')),
  ADD COLUMN fee_flat_minor bigint NOT NULL DEFAULT 0 CHECK (fee_flat_minor >= 0);
--> statement-breakpoint
ALTER TABLE property.leases ADD COLUMN renewal_assignee text;
--> statement-breakpoint
CREATE TABLE property.custom_fields (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  entity text NOT NULL CHECK (entity IN ('property','lease','owner','tenant','vendor')),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (kind IN ('text','number','date','yes_no','choice')),
  choices text[] NOT NULL DEFAULT '{}',
  sort int NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, entity, label)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.custom_fields'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.custom_fields'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.custom_fields FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.custom_fields TO rental_app;
--> statement-breakpoint
CREATE TABLE property.custom_values (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  field_id uuid NOT NULL,
  entity_id uuid NOT NULL,
  value text NOT NULL CHECK (length(value) <= 2000),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, field_id, entity_id),
  FOREIGN KEY (tenant_id, field_id) REFERENCES property.custom_fields (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.custom_values'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.custom_values'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.custom_values FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON property.custom_values TO rental_app;
--> statement-breakpoint
CREATE TABLE property.import_runs (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('properties')),
  rows int NOT NULL,
  created int NOT NULL,
  skipped jsonb NOT NULL DEFAULT '[]',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.import_runs'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.import_runs'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.import_runs FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.import_runs TO rental_app;
--> statement-breakpoint
CREATE TABLE property.book_locks (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  locked_through date NOT NULL,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.book_locks'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.book_locks'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.book_locks FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.book_locks TO rental_app;
--> statement-breakpoint
-- Nothing can be posted on or before the lock date. Corrections go in as new entries dated today.
CREATE FUNCTION property.book_lock_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE d date;
BEGIN
  SELECT locked_through INTO d FROM property.book_locks WHERE tenant_id = NEW.tenant_id;
  IF d IS NOT NULL AND NEW.effective_on <= d THEN
    RAISE EXCEPTION 'LOCKED: the books are locked through %; date it after that', d USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_book_lock BEFORE INSERT ON platform.journal_entries
  FOR EACH ROW EXECUTE FUNCTION property.book_lock_guard();
--> statement-breakpoint
-- Texas brokers keep trust records for four years. A purge of a workspace with trust entries in the
-- last four years is refused, unless an operator sets app.retention_override for a test or demo reset.
CREATE FUNCTION property.retention_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF coalesce(current_setting('app.retention_override', true), '') = 'on' THEN RETURN OLD; END IF;
  IF EXISTS (SELECT 1 FROM platform.journal_entries e WHERE e.tenant_id = OLD.id AND e.posted_at > now() - interval '4 years') THEN
    RAISE EXCEPTION 'RETENTION: this workspace has trust records from the last four years; they must be kept' USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER tenants_retention BEFORE DELETE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION property.retention_guard();

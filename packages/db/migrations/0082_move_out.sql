-- Move-out and deposit disposition (PM7-01, PM7-02 first slice). One row per lease: opened at move-out,
-- prepared with deductions by one person, approved by another. New table only.
CREATE TABLE property.deposit_dispositions (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  lease_id uuid NOT NULL,
  surrendered_on date NOT NULL,
  due_on date NOT NULL,
  forwarding_address text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','prepared','approved')),
  held_minor bigint NOT NULL DEFAULT 0 CHECK (held_minor >= 0),
  applied_minor bigint NOT NULL DEFAULT 0 CHECK (applied_minor >= 0),
  refund_minor bigint NOT NULL DEFAULT 0 CHECK (refund_minor >= 0),
  balance_due_minor bigint NOT NULL DEFAULT 0 CHECK (balance_due_minor >= 0),
  lines jsonb NOT NULL DEFAULT '[]',
  prepared_by text,
  approved_by text,
  approved_at timestamptz,
  sent_at timestamptz,
  journal_entry_id uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, lease_id),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES property.leases (tenant_id, id),
  CHECK (applied_minor + refund_minor = held_minor),
  CHECK (status <> 'approved' OR (prepared_by IS NOT NULL AND approved_by IS NOT NULL AND approved_by <> prepared_by))
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.deposit_dispositions'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.deposit_dispositions'::regclass);
--> statement-breakpoint
-- A tenant sees the itemisation once it is approved.
SELECT app_enable_portal_read('property.deposit_dispositions'::regclass, $r$status = 'approved' AND property.tenant_has_lease(lease_id)$r$);
--> statement-breakpoint
REVOKE ALL ON property.deposit_dispositions FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.deposit_dispositions TO rental_app;
--> statement-breakpoint
CREATE FUNCTION property.disposition_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- After approval only "the refund was sent" may be added.
  IF OLD.status = 'approved' AND (to_jsonb(NEW) - 'sent_at' - 'journal_entry_id') IS DISTINCT FROM (to_jsonb(OLD) - 'sent_at' - 'journal_entry_id') THEN
    RAISE EXCEPTION 'DISPOSITION: an approved itemisation cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.journal_entry_id IS NOT NULL AND NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'DISPOSITION: an approved itemisation cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER deposit_dispositions_guard BEFORE UPDATE ON property.deposit_dispositions FOR EACH ROW EXECUTE FUNCTION property.disposition_guard();

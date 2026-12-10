-- QA AM-02: every bounced payment gets its own returned-payment fee. Rent, deposit and late fees stay
-- one per lease, code and day; a returned fee is one per bounced receipt (source_key).
ALTER TABLE property.charges ADD COLUMN source_key text;
--> statement-breakpoint
ALTER TABLE property.charges DROP CONSTRAINT charges_tenant_id_lease_id_code_due_on_key;
--> statement-breakpoint
CREATE UNIQUE INDEX charges_one_per_day ON property.charges (tenant_id, lease_id, code, due_on) WHERE code <> 'returned_fee';
--> statement-breakpoint
CREATE UNIQUE INDEX charges_source_key ON property.charges (tenant_id, source_key) WHERE source_key IS NOT NULL;
--> statement-breakpoint
-- QA AM-01: rent and deposit bills cannot be dated on or before the books lock. Fees made by the rules
-- (late, returned) carry the date of what they relate to and are added after the fact on purpose.
CREATE FUNCTION property.charge_lock_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE d date;
BEGIN
  IF NEW.code IN ('rent', 'deposit') THEN
    SELECT locked_through INTO d FROM property.book_locks WHERE tenant_id = NEW.tenant_id;
    IF d IS NOT NULL AND NEW.due_on <= d THEN
      RAISE EXCEPTION 'LOCKED: the books are locked through %; date it after that', d USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.charge_lock_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER charges_book_lock BEFORE INSERT ON property.charges
  FOR EACH ROW EXECUTE FUNCTION property.charge_lock_guard();

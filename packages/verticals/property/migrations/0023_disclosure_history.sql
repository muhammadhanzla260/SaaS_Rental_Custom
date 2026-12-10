-- QA JG-08: every wording of every disclosure is kept, so an acknowledgement can always show the text
-- the person saw. Rows are only ever added.
CREATE TABLE property.disclosure_versions (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  disclosure_id uuid NOT NULL,
  version int NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  sha256 text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, disclosure_id, version),
  FOREIGN KEY (tenant_id, disclosure_id) REFERENCES property.disclosures (tenant_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.disclosure_versions'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.disclosure_versions'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.disclosure_versions FROM rental_app;
--> statement-breakpoint
GRANT SELECT ON property.disclosure_versions TO rental_app;
--> statement-breakpoint
CREATE FUNCTION property.keep_disclosure_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.version <> OLD.version OR NEW.title <> OLD.title THEN
    INSERT INTO property.disclosure_versions (tenant_id, disclosure_id, version, title, body, sha256, created_by)
      VALUES (NEW.tenant_id, NEW.id, NEW.version, NEW.title, NEW.body, encode(sha256(convert_to(NEW.body, 'UTF8')), 'hex'), NEW.updated_by)
      ON CONFLICT (tenant_id, disclosure_id, version) DO UPDATE SET title = excluded.title;
  END IF;
  -- The wording of a version never changes: a new body must come with a new version number.
  IF TG_OP = 'UPDATE' AND NEW.body <> OLD.body AND NEW.version = OLD.version THEN
    RAISE EXCEPTION 'DISCLOSURE_VERSION: changed wording needs a new version' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.keep_disclosure_version() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER disclosures_keep_version AFTER INSERT OR UPDATE ON property.disclosures
  FOR EACH ROW EXECUTE FUNCTION property.keep_disclosure_version();
--> statement-breakpoint
INSERT INTO property.disclosure_versions (tenant_id, disclosure_id, version, title, body, sha256, created_by, created_at)
  SELECT tenant_id, id, version, title, body, encode(sha256(convert_to(body, 'UTF8')), 'hex'), updated_by, updated_at FROM property.disclosures
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- QA JG-12: the database, not only the app, stops history being rewritten.
-- Moving the books lock back (or clearing it) needs the business owner, checked against memberships.
CREATE FUNCTION property.book_lock_change_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.locked_through < OLD.locked_through AND NOT EXISTS (
       SELECT 1 FROM public.memberships m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.updated_by AND m.role = 'owner' AND m.status = 'active') THEN
    RAISE EXCEPTION 'LOCK_BACK: only the business owner can move the lock date back' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER book_locks_change BEFORE UPDATE ON property.book_locks
  FOR EACH ROW EXECUTE FUNCTION property.book_lock_change_guard();
--> statement-breakpoint
REVOKE DELETE ON property.book_locks FROM rental_app;
--> statement-breakpoint
CREATE FUNCTION property.clear_book_lock(p_by text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
  IF v_tenant IS NULL OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.tenant_id = v_tenant AND m.user_id = p_by AND m.role = 'owner' AND m.status = 'active') THEN
    RAISE EXCEPTION 'LOCK_BACK: only the business owner can clear the books lock' USING ERRCODE = 'check_violation';
  END IF;
  DELETE FROM property.book_locks WHERE tenant_id = v_tenant;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.clear_book_lock(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.clear_book_lock(text) TO rental_app;
--> statement-breakpoint
-- Fee terms already in force before today keep their numbers; a term can only be ended today or later.
CREATE FUNCTION property.agreement_change_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF (NEW.management_bp, NEW.fee_mode, NEW.fee_flat_minor) IS DISTINCT FROM (OLD.management_bp, OLD.fee_mode, OLD.fee_flat_minor)
     AND lower(OLD.term) < current_date THEN
    RAISE EXCEPTION 'PAST_TERMS: fee terms in force before today cannot change; add new terms from today' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.term IS DISTINCT FROM OLD.term AND (lower(NEW.term) IS DISTINCT FROM lower(OLD.term) OR (upper(NEW.term) IS NOT NULL AND upper(NEW.term) < current_date)) THEN
    RAISE EXCEPTION 'PAST_TERMS: a term can only be ended today or later' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER management_agreements_change BEFORE UPDATE ON property.management_agreements
  FOR EACH ROW EXECUTE FUNCTION property.agreement_change_guard();

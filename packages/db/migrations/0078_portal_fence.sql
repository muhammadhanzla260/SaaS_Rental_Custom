-- PM0-02, first half: before any owner or tenant can sign in, every table refuses a portal session by
-- default. A session is a portal session when app.portal_kind is set; staff, jobs and the public pages
-- never set it, so nothing changes for them. Party-by-party rules arrive with each portal screen.
-- Takes a brief lock on each table: apply at a quiet time (lock_timeout aborts rather than queues).
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE FUNCTION public.app_portal_is_staff() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.portal_kind', true), '') = ''
$$;
--> statement-breakpoint
CREATE FUNCTION public.app_enable_portal_deny(tbl regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('DROP POLICY IF EXISTS portal_staff_only ON %s', tbl);
  EXECUTE format('CREATE POLICY portal_staff_only ON %s AS RESTRICTIVE USING (public.app_portal_is_staff()) WITH CHECK (public.app_portal_is_staff())', tbl);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_enable_portal_deny(regclass) FROM PUBLIC;
--> statement-breakpoint
DO $$
DECLARE t regclass;
BEGIN
  FOR t IN
    SELECT c.oid::regclass FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'cars', 'events', 'platform', 'property') AND c.relkind IN ('r', 'p') AND NOT c.relispartition
      AND c.relrowsecurity AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
    ORDER BY 1
  LOOP
    PERFORM public.app_enable_portal_deny(t);
  END LOOP;
END $$;
--> statement-breakpoint
-- The ledger and month-end functions run as the owner and so skip row-level security. They all start
-- here, so this is where a portal session is turned away.
CREATE OR REPLACE FUNCTION platform.require_tenant() RETURNS uuid LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v uuid := public.app_current_tenant();
BEGIN
  IF v IS NULL THEN RAISE EXCEPTION 'NO_TENANT: no workspace set' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NOT public.app_portal_is_staff() THEN RAISE EXCEPTION 'PORTAL: this is a staff action' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN v;
END $$;

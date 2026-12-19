-- audit_log partitions: the runtime role reaches audit rows through the parent only.
-- A partition named directly is checked on its own grants and RLS, not the parent's. Partitions are made
-- by the owner role, so they picked up its default privileges (SELECT, INSERT, UPDATE, DELETE to rental_app)
-- and had RLS off: rental_app could read every tenant's audit rows, and change or delete them, by naming
-- audit_log_default or audit_log_YYYY_MM. Writes and reads through audit_log are unaffected (Postgres checks
-- the named table only, and the parent's grants and policies stay as they are).

DO $$
DECLARE p regclass;
BEGIN
  FOR p IN SELECT i.inhrelid::regclass FROM pg_inherits i WHERE i.inhparent = 'public.audit_log'::regclass LOOP
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, rental_app', p);
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p);
  END LOOP;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.app_ensure_audit_partition(p_month date DEFAULT ((date_trunc('month'::text, now()) + '1 mon'::interval))::date) RETURNS text
    LANGUAGE plpgsql
    AS $$
DECLARE
  start_d date := make_date(extract(year from p_month)::int, extract(month from p_month)::int, 1);
  lo timestamptz := start_d::timestamp AT TIME ZONE 'UTC';
  hi timestamptz := (start_d + interval '1 month')::timestamp AT TIME ZONE 'UTC';
  part text := format('audit_log_%s', to_char(start_d, 'YYYY_MM'));
BEGIN
  IF to_regclass(part) IS NOT NULL THEN RETURN part; END IF;
  IF EXISTS (SELECT 1 FROM audit_log_default WHERE at >= lo AND at < hi) THEN
    EXECUTE format('CREATE TABLE %I (LIKE audit_log INCLUDING DEFAULTS INCLUDING CONSTRAINTS)', part);
    EXECUTE format('INSERT INTO %I SELECT * FROM audit_log_default WHERE at >= %L AND at < %L', part, lo, hi);
    DELETE FROM audit_log_default WHERE at >= lo AND at < hi;
    EXECUTE format('ALTER TABLE audit_log ATTACH PARTITION %I FOR VALUES FROM (%L) TO (%L)', part, lo, hi);
  ELSE
    EXECUTE format('CREATE TABLE %I PARTITION OF audit_log FOR VALUES FROM (%L) TO (%L)', part, lo, hi);
  END IF;
  -- Reached through audit_log only (0001_audit_partition_lockdown).
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, rental_app', part);
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', part);
  RETURN part;
END $$;

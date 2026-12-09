-- QA JG-02: a bounce after earned fees were moved to operating leaves the trust account owed money by
-- the company (fees payable below zero). That is now an exception, and every exception about a
-- balance closes on its own once the balance is back at or above zero (money from the owner, a
-- repayment from operating, or fees earned later).
ALTER TABLE platform.ledger_exceptions DROP CONSTRAINT IF EXISTS ledger_exceptions_kind_check;
--> statement-breakpoint
ALTER TABLE platform.ledger_exceptions ADD CONSTRAINT ledger_exceptions_kind_check
  CHECK (kind IN ('negative_client_balance','reconciliation_difference','aged_suspense','late_deposit','return_after_payout','fee_owed_to_trust'));
--> statement-breakpoint
-- Runs at commit, so a balance that dips inside one entry and comes back is never reported.
CREATE OR REPLACE FUNCTION platform.watch_balances() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_acct record;
  v_total bigint;
  v_bal bigint;
BEGIN
  SELECT a.id, a.code, a.client_funds, k.kind AS book_kind INTO v_acct
    FROM platform.ledger_accounts a JOIN platform.books k ON k.tenant_id = a.tenant_id AND k.id = a.book_id
    WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id;
  IF NOT FOUND OR v_acct.book_kind <> 'trust' THEN RETURN NULL; END IF;

  IF v_acct.code = '2400' THEN
    SELECT coalesce(sum(balance_minor), 0) INTO v_total FROM platform.ledger_balances
      WHERE tenant_id = NEW.tenant_id AND account_id = v_acct.id;
    IF v_total < 0 THEN
      UPDATE platform.ledger_exceptions SET amount_minor = -v_total
        WHERE tenant_id = NEW.tenant_id AND kind = 'fee_owed_to_trust' AND account_id = v_acct.id AND status = 'open';
      IF NOT FOUND THEN
        INSERT INTO platform.ledger_exceptions (tenant_id, book_id, kind, account_id, dim_key, amount_minor)
          VALUES (NEW.tenant_id, NEW.book_id, 'fee_owed_to_trust', v_acct.id, 'fees-owed', -v_total);
      END IF;
    ELSE
      UPDATE platform.ledger_exceptions SET status = 'resolved', resolved_by = 'system', resolution = 'Fees owed to the trust account were repaid.'
        WHERE tenant_id = NEW.tenant_id AND kind = 'fee_owed_to_trust' AND account_id = v_acct.id AND status = 'open';
    END IF;
  ELSIF v_acct.client_funds THEN
    SELECT balance_minor INTO v_bal FROM platform.ledger_balances
      WHERE tenant_id = NEW.tenant_id AND book_id = NEW.book_id AND account_id = v_acct.id AND dim_key = NEW.dim_key;
    IF v_bal >= 0 THEN
      UPDATE platform.ledger_exceptions SET status = 'resolved', resolved_by = 'system', resolution = 'The balance is no longer below zero.'
        WHERE tenant_id = NEW.tenant_id AND kind = 'negative_client_balance' AND account_id = v_acct.id AND dim_key = NEW.dim_key AND status = 'open';
    ELSE
      -- One open problem per balance, kept at the current shortfall.
      UPDATE platform.ledger_exceptions x SET amount_minor = -v_bal
        WHERE x.tenant_id = NEW.tenant_id AND x.kind = 'negative_client_balance' AND x.account_id = v_acct.id AND x.dim_key = NEW.dim_key AND x.status = 'open';
    END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION platform.watch_balances() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS watch_balances ON platform.ledger_balances;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER watch_balances AFTER INSERT OR UPDATE ON platform.ledger_balances
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION platform.watch_balances();
--> statement-breakpoint
-- QA JG-01: audit_log partitions are reached only through audit_log (which has RLS). Direct access
-- to a partition skips the policy, so the app role gets none.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.oid::regclass AS t FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'public.audit_log'::regclass LOOP
    EXECUTE format('REVOKE ALL ON %s FROM rental_app, PUBLIC', r.t);
  END LOOP;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_ensure_audit_partition(p_month date DEFAULT (date_trunc('month', now()) + interval '1 month')::date)
RETURNS text LANGUAGE plpgsql AS $$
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
  -- Reached only through audit_log, whose row-level security applies (QA JG-01).
  EXECUTE format('REVOKE ALL ON %I FROM rental_app, PUBLIC', part);
  RETURN part;
END $$;

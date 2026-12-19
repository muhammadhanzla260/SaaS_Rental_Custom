-- PM0-08, PM4-05 to PM4-07 (data-model sections 3.3 and 4.6): bank statements, matching, three-way
-- reconciliation, period close, the payout gate and owner statements. The figures of a reconciliation and
-- of a statement are computed here from the ledger; the app cannot write them. Additive.
CREATE TABLE platform.bank_statements (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  bank_account_id uuid NOT NULL,
  period char(7) NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  opening_minor bigint NOT NULL,
  closing_minor bigint NOT NULL,
  file_sha256 text NOT NULL,
  imported_by text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bank_account_id, period),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES platform.bank_accounts (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.bank_statements'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON platform.bank_statements TO rental_app;
--> statement-breakpoint
CREATE TABLE platform.bank_statement_lines (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  statement_id uuid NOT NULL,
  posted_on date NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor <> 0),
  description text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, statement_id) REFERENCES platform.bank_statements (tenant_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.bank_statement_lines'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON platform.bank_statement_lines TO rental_app;
--> statement-breakpoint
-- One cash line of the books is explained by one bank line; a bank line may explain several.
CREATE TABLE platform.bank_matches (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  statement_line_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  line_no smallint NOT NULL,
  matched_by text NOT NULL,
  matched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, entry_id, line_no),
  FOREIGN KEY (tenant_id, statement_line_id) REFERENCES platform.bank_statement_lines (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, entry_id, line_no) REFERENCES platform.journal_lines (tenant_id, entry_id, line_no)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.bank_matches'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON platform.bank_matches TO rental_app;
--> statement-breakpoint
CREATE TABLE platform.reconciliations (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  book_id uuid NOT NULL,
  period char(7) NOT NULL,
  statement_id uuid NOT NULL,
  bank_balance_minor bigint NOT NULL,
  deposits_in_transit_minor bigint NOT NULL,
  outstanding_payments_minor bigint NOT NULL,
  adjusted_bank_minor bigint GENERATED ALWAYS AS (bank_balance_minor + deposits_in_transit_minor - outstanding_payments_minor) STORED,
  book_cash_minor bigint NOT NULL,
  client_ledgers_minor bigint NOT NULL,
  book_assets_minor bigint NOT NULL,
  unmatched_bank_lines integer NOT NULL,
  status text NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared','approved')),
  prepared_by text NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT now(),
  approved_by text,
  approved_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, book_id, period),
  FOREIGN KEY (tenant_id, book_id) REFERENCES platform.books (tenant_id, id),
  FOREIGN KEY (tenant_id, statement_id) REFERENCES platform.bank_statements (tenant_id, id),
  CHECK (approved_by IS NULL OR approved_by <> prepared_by),
  CHECK (status <> 'approved' OR (adjusted_bank_minor = book_cash_minor AND book_assets_minor = client_ledgers_minor
         AND unmatched_bank_lines = 0 AND approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.reconciliations'::regclass);
--> statement-breakpoint
GRANT SELECT ON platform.reconciliations TO rental_app;
--> statement-breakpoint
-- A reconciled month's statement and matches are part of the record.
CREATE FUNCTION platform.reconciled_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_row record; v_statement uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  IF TG_TABLE_NAME = 'bank_statements' THEN v_statement := v_row.id;
  ELSIF TG_TABLE_NAME = 'bank_statement_lines' THEN v_statement := v_row.statement_id;
  ELSE SELECT statement_id INTO v_statement FROM platform.bank_statement_lines WHERE tenant_id = v_row.tenant_id AND id = v_row.statement_line_id;
  END IF;
  IF EXISTS (SELECT 1 FROM platform.reconciliations WHERE tenant_id = v_row.tenant_id AND statement_id = v_statement AND status = 'approved') THEN
    RAISE EXCEPTION 'RECONCILED: an approved month cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN v_row;
END $$;
--> statement-breakpoint
CREATE TRIGGER bank_statements_reconciled BEFORE DELETE ON platform.bank_statements FOR EACH ROW EXECUTE FUNCTION platform.reconciled_guard();
--> statement-breakpoint
CREATE TRIGGER bank_statement_lines_reconciled BEFORE INSERT ON platform.bank_statement_lines FOR EACH ROW EXECUTE FUNCTION platform.reconciled_guard();
--> statement-breakpoint
CREATE TRIGGER bank_matches_reconciled BEFORE INSERT OR DELETE ON platform.bank_matches FOR EACH ROW EXECUTE FUNCTION platform.reconciled_guard();
--> statement-breakpoint
CREATE FUNCTION platform.reconciliation_figures(p_tenant uuid, p_book uuid, p_statement uuid)
RETURNS TABLE (bank bigint, in_transit bigint, outstanding bigint, cash bigint, liabilities bigint, assets bigint, unmatched integer)
LANGUAGE sql STABLE AS $$
  WITH s AS (SELECT *, (to_date(period, 'YYYY-MM') + interval '1 month - 1 day')::date AS ends FROM platform.bank_statements WHERE tenant_id = p_tenant AND id = p_statement),
  l AS (
    SELECT a.type, a.is_cash, j.entry_id, j.line_no, j.debit_minor - j.credit_minor AS net
    FROM platform.journal_lines j
    JOIN platform.journal_entries e ON e.tenant_id = j.tenant_id AND e.id = j.entry_id
    JOIN platform.ledger_accounts a ON a.tenant_id = j.tenant_id AND a.id = j.account_id
    WHERE j.tenant_id = p_tenant AND e.book_id = p_book AND e.effective_on <= (SELECT ends FROM s)),
  open_cash AS (
    SELECT l.net FROM l WHERE l.is_cash AND NOT EXISTS (
      SELECT 1 FROM platform.bank_matches m
      JOIN platform.bank_statement_lines b ON b.tenant_id = m.tenant_id AND b.id = m.statement_line_id
      WHERE m.tenant_id = p_tenant AND m.entry_id = l.entry_id AND m.line_no = l.line_no AND b.posted_on <= (SELECT ends FROM s)))
  SELECT (SELECT closing_minor FROM s),
    coalesce((SELECT sum(net) FROM open_cash WHERE net > 0), 0)::bigint,
    coalesce((SELECT -sum(net) FROM open_cash WHERE net < 0), 0)::bigint,
    coalesce((SELECT sum(net) FROM l WHERE is_cash), 0)::bigint,
    coalesce((SELECT -sum(net) FROM l WHERE type = 'liability'), 0)::bigint,
    coalesce((SELECT sum(net) FROM l WHERE type = 'asset'), 0)::bigint,
    -- A bank line is explained only when the book lines matched to it add up to it.
    (SELECT count(*)::integer FROM platform.bank_statement_lines b JOIN platform.bank_statements bs ON bs.tenant_id = b.tenant_id AND bs.id = b.statement_id
      WHERE b.tenant_id = p_tenant AND bs.bank_account_id = (SELECT bank_account_id FROM s) AND b.posted_on <= (SELECT ends FROM s)
        AND b.amount_minor IS DISTINCT FROM (SELECT sum(j.debit_minor - j.credit_minor) FROM platform.bank_matches m
          JOIN platform.journal_lines j ON j.tenant_id = m.tenant_id AND j.entry_id = m.entry_id AND j.line_no = m.line_no
          WHERE m.tenant_id = p_tenant AND m.statement_line_id = b.id))
$$;
--> statement-breakpoint
CREATE FUNCTION platform.prepare_reconciliation(p_statement uuid, p_by text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid := platform.require_tenant(); s platform.bank_statements; b platform.books; v_id uuid; f record;
BEGIN
  SELECT * INTO s FROM platform.bank_statements WHERE tenant_id = v_tenant AND id = p_statement;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: no such statement' USING ERRCODE = 'check_violation'; END IF;
  IF s.period >= to_char(current_date, 'YYYY-MM') THEN RAISE EXCEPTION 'MONTH_OPEN: the month has not ended' USING ERRCODE = 'check_violation'; END IF;
  SELECT * INTO b FROM platform.books WHERE tenant_id = v_tenant AND bank_account_id = s.bank_account_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM platform.reconciliations WHERE tenant_id = v_tenant AND book_id = b.id AND period = s.period AND status = 'approved') THEN
    RAISE EXCEPTION 'RECONCILED: this month is already approved' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO f FROM platform.reconciliation_figures(v_tenant, b.id, p_statement);
  INSERT INTO platform.reconciliations AS r (tenant_id, book_id, period, statement_id, bank_balance_minor, deposits_in_transit_minor,
      outstanding_payments_minor, book_cash_minor, client_ledgers_minor, book_assets_minor, unmatched_bank_lines, prepared_by)
    VALUES (v_tenant, b.id, s.period, s.id, f.bank, f.in_transit, f.outstanding, f.cash, f.liabilities, f.assets, f.unmatched, p_by)
    ON CONFLICT (tenant_id, book_id, period) DO UPDATE SET statement_id = excluded.statement_id, bank_balance_minor = excluded.bank_balance_minor,
      deposits_in_transit_minor = excluded.deposits_in_transit_minor, outstanding_payments_minor = excluded.outstanding_payments_minor,
      book_cash_minor = excluded.book_cash_minor, client_ledgers_minor = excluded.client_ledgers_minor, book_assets_minor = excluded.book_assets_minor,
      unmatched_bank_lines = excluded.unmatched_bank_lines, prepared_by = excluded.prepared_by, prepared_at = now()
    RETURNING r.id INTO v_id;
  RETURN v_id;
END $$;
--> statement-breakpoint
-- Approval recomputes everything, so nothing that happened since preparing slips through; then it closes the month.
CREATE FUNCTION platform.approve_reconciliation(p_id uuid, p_by text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid := platform.require_tenant(); r platform.reconciliations; f record;
BEGIN
  SELECT * INTO r FROM platform.reconciliations WHERE tenant_id = v_tenant AND id = p_id;
  IF NOT FOUND OR r.status <> 'prepared' THEN RAISE EXCEPTION 'NOT_FOUND: nothing waiting for approval' USING ERRCODE = 'check_violation'; END IF;
  PERFORM 1 FROM platform.books WHERE tenant_id = v_tenant AND id = r.book_id FOR UPDATE;
  IF r.prepared_by = p_by THEN RAISE EXCEPTION 'SECOND_PERSON: someone else must approve' USING ERRCODE = 'check_violation'; END IF;
  SELECT * INTO f FROM platform.reconciliation_figures(v_tenant, r.book_id, r.statement_id);
  IF f.bank + f.in_transit - f.outstanding <> f.cash OR f.assets <> f.liabilities OR f.unmatched <> 0 THEN
    RAISE EXCEPTION 'DIFFERENCE: the bank, the books and the client balances do not agree' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE platform.reconciliations SET bank_balance_minor = f.bank, deposits_in_transit_minor = f.in_transit, outstanding_payments_minor = f.outstanding,
    book_cash_minor = f.cash, client_ledgers_minor = f.liabilities, book_assets_minor = f.assets, unmatched_bank_lines = f.unmatched,
    status = 'approved', approved_by = p_by, approved_at = now() WHERE tenant_id = v_tenant AND id = p_id;
  INSERT INTO platform.ledger_periods (tenant_id, book_id, period) VALUES (v_tenant, r.book_id, r.period) ON CONFLICT DO NOTHING;
  UPDATE platform.ledger_periods SET status = 'closed', closed_by = p_by, closed_at = now()
    WHERE tenant_id = v_tenant AND book_id = r.book_id AND period = r.period AND status = 'open';
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION platform.close_period(p_book uuid, p_period text, p_closed_by text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid := platform.require_tenant(); b platform.books;
BEGIN
  SELECT * INTO b FROM platform.books WHERE tenant_id = v_tenant AND id = p_book FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOK: unknown book' USING ERRCODE = 'check_violation'; END IF;
  IF b.kind = 'trust' AND NOT EXISTS (SELECT 1 FROM platform.reconciliations WHERE tenant_id = v_tenant AND book_id = p_book AND period = p_period AND status = 'approved') THEN
    RAISE EXCEPTION 'NOT_RECONCILED: a trust period needs an approved reconciliation' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE platform.ledger_periods SET status = 'closed', closed_by = p_closed_by, closed_at = now()
    WHERE tenant_id = v_tenant AND book_id = p_book AND period = p_period AND status = 'open';
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: no open period %', p_period USING ERRCODE = 'check_violation'; END IF;
END $$;
--> statement-breakpoint
-- Invariant I9: owners are paid only after last month is reconciled (when the books go back that far).
CREATE FUNCTION property.payout_needs_reconciliation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_last char(7) := to_char(current_date - interval '1 month', 'YYYY-MM');
BEGIN
  IF NEW.status = 'approved' AND OLD.status <> 'approved' AND EXISTS (
       SELECT 1 FROM platform.books b JOIN platform.journal_entries e ON e.tenant_id = b.tenant_id AND e.book_id = b.id
       WHERE b.tenant_id = NEW.tenant_id AND b.kind = 'trust' AND e.period <= v_last
         AND NOT EXISTS (SELECT 1 FROM platform.reconciliations r WHERE r.tenant_id = b.tenant_id AND r.book_id = b.id AND r.period = v_last AND r.status = 'approved'))
  THEN
    RAISE EXCEPTION 'NOT_RECONCILED: reconcile % before paying owners', v_last USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER payout_batches_reconciled BEFORE UPDATE ON property.payout_batches FOR EACH ROW EXECUTE FUNCTION property.payout_needs_reconciliation();
--> statement-breakpoint
CREATE TABLE property.owner_statements (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  owner_party_id uuid NOT NULL,
  period char(7) NOT NULL,
  beginning_minor bigint NOT NULL,
  receipts_minor bigint NOT NULL,
  fees_minor bigint NOT NULL,
  payouts_minor bigint NOT NULL,
  other_minor bigint NOT NULL,
  ending_minor bigint NOT NULL,
  lines jsonb NOT NULL,
  reconciliation_id uuid NOT NULL,
  issued_by text NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, owner_party_id, period),
  FOREIGN KEY (tenant_id, owner_party_id) REFERENCES public.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, reconciliation_id) REFERENCES platform.reconciliations (tenant_id, id),
  CHECK (beginning_minor + receipts_minor - fees_minor - payouts_minor + other_minor = ending_minor)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.owner_statements'::regclass);
--> statement-breakpoint
GRANT SELECT ON property.owner_statements TO rental_app;
--> statement-breakpoint
CREATE TRIGGER owner_statements_immutable BEFORE UPDATE OR DELETE ON property.owner_statements FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
CREATE FUNCTION property.issue_owner_statements(p_period text, p_by text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid := platform.require_tenant(); r platform.reconciliations; n integer;
BEGIN
  SELECT x.* INTO r FROM platform.reconciliations x JOIN platform.books b ON b.tenant_id = x.tenant_id AND b.id = x.book_id AND b.kind = 'trust'
    WHERE x.tenant_id = v_tenant AND x.period = p_period AND x.status = 'approved';
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_RECONCILED: approve the reconciliation first' USING ERRCODE = 'check_violation'; END IF;
  WITH l AS (
    SELECT j.party_id, j.subject_id, e.period, e.effective_on, e.entry_no, coalesce(o.kind, e.kind) AS kind,
           coalesce(ol.memo, j.memo) = 'Management fee' AS is_fee, j.credit_minor - j.debit_minor AS net
    FROM platform.journal_lines j
    JOIN platform.journal_entries e ON e.tenant_id = j.tenant_id AND e.id = j.entry_id AND e.book_id = r.book_id
    JOIN platform.ledger_accounts a ON a.tenant_id = j.tenant_id AND a.id = j.account_id AND a.code = '2000'
    LEFT JOIN platform.journal_entries o ON o.tenant_id = e.tenant_id AND o.id = e.reverses_entry_id
    LEFT JOIN platform.journal_lines ol ON ol.tenant_id = e.tenant_id AND ol.entry_id = o.id AND ol.line_no = j.line_no
    WHERE j.tenant_id = v_tenant AND e.period <= p_period)
  INSERT INTO property.owner_statements (tenant_id, owner_party_id, period, beginning_minor, receipts_minor, fees_minor, payouts_minor,
      other_minor, ending_minor, lines, reconciliation_id, issued_by)
    SELECT v_tenant, l.party_id, p_period,
      coalesce(sum(net) FILTER (WHERE l.period < p_period), 0),
      coalesce(sum(net) FILTER (WHERE l.period = p_period AND kind = 'allocation' AND is_fee IS NOT TRUE), 0),
      coalesce(-sum(net) FILTER (WHERE l.period = p_period AND kind = 'allocation' AND is_fee), 0),
      coalesce(-sum(net) FILTER (WHERE l.period = p_period AND kind = 'payout'), 0),
      coalesce(sum(net) FILTER (WHERE l.period = p_period AND kind NOT IN ('allocation', 'payout')), 0),
      sum(net),
      coalesce(jsonb_agg(jsonb_build_object('date', l.effective_on, 'property', p.name, 'amount', net,
          'what', CASE WHEN kind = 'allocation' AND is_fee THEN 'Management fee' WHEN kind = 'allocation' THEN 'Rent' WHEN kind = 'payout' THEN 'Payout to you' ELSE 'Adjustment' END
        ) ORDER BY l.effective_on, l.entry_no) FILTER (WHERE l.period = p_period), '[]'::jsonb),
      r.id, p_by
    FROM l JOIN property.properties p ON p.tenant_id = v_tenant AND p.id = l.subject_id
    GROUP BY l.party_id
    HAVING count(*) FILTER (WHERE l.period = p_period) > 0 OR sum(net) <> 0
    ON CONFLICT (tenant_id, owner_party_id, period) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION platform.prepare_reconciliation(uuid, text), platform.approve_reconciliation(uuid, text),
  property.issue_owner_statements(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION platform.prepare_reconciliation(uuid, text), platform.approve_reconciliation(uuid, text),
  property.issue_owner_statements(text, text) TO rental_app;

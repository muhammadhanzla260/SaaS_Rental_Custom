-- Late fees and the minimum management fee. Additive; the widened check is on a new table.
ALTER TABLE property.charges DROP CONSTRAINT charges_code_check;
--> statement-breakpoint
ALTER TABLE property.charges ADD CONSTRAINT charges_code_check CHECK (code IN ('rent','deposit','late_fee'));
--> statement-breakpoint
-- One run per property and month, so the minimum is never charged twice.
CREATE TABLE property.fee_runs (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  property_id uuid NOT NULL,
  period char(7) NOT NULL,
  collected_minor bigint NOT NULL,
  charged_minor bigint NOT NULL CHECK (charged_minor >= 0),
  uncollected_minor bigint NOT NULL CHECK (uncollected_minor >= 0),
  journal_entry_id uuid,
  run_by text NOT NULL,
  run_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, property_id, period),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property.properties (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.fee_runs'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.fee_runs'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.fee_runs FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.fee_runs TO rental_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION property.issue_owner_statements(p_period text, p_by text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid := platform.require_tenant(); r platform.reconciliations; n integer;
BEGIN
  SELECT x.* INTO r FROM platform.reconciliations x JOIN platform.books b ON b.tenant_id = x.tenant_id AND b.id = x.book_id AND b.kind = 'trust'
    WHERE x.tenant_id = v_tenant AND x.period = p_period AND x.status = 'approved';
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_RECONCILED: approve the reconciliation first' USING ERRCODE = 'check_violation'; END IF;
  WITH l AS (
    SELECT j.party_id, j.subject_id, e.period, e.effective_on, e.entry_no, coalesce(o.kind, e.kind) AS kind,
           coalesce(ol.memo, j.memo) = 'Management fee' AS is_fee, coalesce(ol.memo, j.memo) = 'Late fee' AS is_late, j.credit_minor - j.debit_minor AS net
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
      coalesce(-sum(net) FILTER (WHERE l.period = p_period AND kind IN ('allocation', 'fee') AND is_fee), 0),
      coalesce(-sum(net) FILTER (WHERE l.period = p_period AND kind = 'payout'), 0),
      coalesce(sum(net) FILTER (WHERE l.period = p_period AND kind NOT IN ('allocation', 'payout') AND NOT (kind = 'fee' AND is_fee IS TRUE)), 0),
      sum(net),
      coalesce(jsonb_agg(jsonb_build_object('date', l.effective_on, 'property', p.name, 'amount', net,
          'what', CASE WHEN kind IN ('allocation', 'fee') AND is_fee THEN 'Management fee' WHEN kind = 'allocation' AND is_late THEN 'Late fee' WHEN kind = 'allocation' THEN 'Rent' WHEN kind = 'payout' THEN 'Payout to you' ELSE 'Adjustment' END
        ) ORDER BY l.effective_on, l.entry_no) FILTER (WHERE l.period = p_period), '[]'::jsonb),
      r.id, p_by
    FROM l JOIN property.properties p ON p.tenant_id = v_tenant AND p.id = l.subject_id
    GROUP BY l.party_id
    HAVING count(*) FILTER (WHERE l.period = p_period) > 0 OR sum(net) <> 0
    ON CONFLICT (tenant_id, owner_party_id, period) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

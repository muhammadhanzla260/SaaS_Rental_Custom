-- Lease terms and renewals, the monthly rent schedule, and fees the owner owes the broker (placement,
-- renewal, others). Additive: one nullable column, two new tables, the statement function replaced.
ALTER TABLE property.leases ADD COLUMN term_ends_on date;
--> statement-breakpoint
ALTER TABLE property.leases ADD CONSTRAINT leases_term_after_start CHECK (term_ends_on IS NULL OR term_ends_on > lower(occupancy));
--> statement-breakpoint
-- Each term of a lease: the first one, then each renewal offered. The rent in force on a day is the rent
-- of the latest accepted term that has started. A term with no end date is month to month.
CREATE TABLE property.lease_terms (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  lease_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('initial','renewal')),
  starts_on date NOT NULL,
  ends_on date,
  rent_minor bigint NOT NULL CHECK (rent_minor > 0),
  status text NOT NULL CHECK (status IN ('offered','accepted','declined','withdrawn')),
  offer_expires_on date,
  note text,
  offered_by text NOT NULL,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES property.leases (tenant_id, id),
  CHECK (ends_on IS NULL OR ends_on > starts_on),
  CHECK ((status = 'offered') = (decided_at IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX lease_terms_one_open_offer ON property.lease_terms (tenant_id, lease_id) WHERE status = 'offered';
--> statement-breakpoint
CREATE UNIQUE INDEX lease_terms_one_start ON property.lease_terms (tenant_id, lease_id, starts_on) WHERE status = 'accepted';
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.lease_terms'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.lease_terms'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_read('property.lease_terms'::regclass, $r$status <> 'withdrawn' AND property.tenant_has_lease(lease_id)$r$);
--> statement-breakpoint
REVOKE ALL ON property.lease_terms FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.lease_terms TO rental_app;
--> statement-breakpoint
-- A decided term is history: it never changes again.
CREATE FUNCTION property.lease_term_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'offered' THEN RAISE EXCEPTION 'TERM_DECIDED: a decided lease term cannot change' USING ERRCODE = 'check_violation'; END IF;
  IF NEW.lease_id <> OLD.lease_id OR NEW.starts_on <> OLD.starts_on OR NEW.rent_minor <> OLD.rent_minor OR NEW.ends_on IS DISTINCT FROM OLD.ends_on THEN
    RAISE EXCEPTION 'TERM_FIXED: withdraw the offer and make a new one' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER lease_term_guard BEFORE UPDATE ON property.lease_terms FOR EACH ROW EXECUTE FUNCTION property.lease_term_guard();
--> statement-breakpoint
CREATE TRIGGER lease_term_no_delete BEFORE DELETE ON property.lease_terms FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- Leases made before this migration get their first term from the lease itself.
INSERT INTO property.lease_terms (tenant_id, lease_id, kind, starts_on, rent_minor, status, offered_by, decided_by, decided_at)
  SELECT tenant_id, id, 'initial', lower(occupancy), rent_minor, 'accepted', 'migration', 'migration', created_at FROM property.leases;
--> statement-breakpoint
-- What an owner owes the broker beyond the monthly percentage. Taken from the owner's cleared money in
-- trust as it becomes available, never more than is there.
CREATE TABLE property.owner_fees (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL,
  lease_id uuid,
  kind text NOT NULL CHECK (kind IN ('placement','renewal','other')),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  collected_minor bigint NOT NULL DEFAULT 0 CHECK (collected_minor >= 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','collected','waived')),
  source_key text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  waived_by text,
  waived_at timestamptz,
  waive_reason text,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, source_key),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property.properties (tenant_id, id),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES property.leases (tenant_id, id),
  CHECK (collected_minor <= amount_minor),
  CHECK ((status = 'collected') = (collected_minor = amount_minor)),
  CHECK (status <> 'waived' OR (waived_by IS NOT NULL AND waive_reason IS NOT NULL))
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.owner_fees'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.owner_fees'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_read('property.owner_fees'::regclass, 'property.owner_has_property(property_id)');
--> statement-breakpoint
REVOKE ALL ON property.owner_fees FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.owner_fees TO rental_app;
--> statement-breakpoint
-- Collected money only goes up, and a closed fee stays closed.
CREATE FUNCTION property.owner_fee_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN RAISE EXCEPTION 'FEE_CLOSED: this fee is closed' USING ERRCODE = 'check_violation'; END IF;
  IF NEW.collected_minor < OLD.collected_minor OR NEW.amount_minor <> OLD.amount_minor OR NEW.property_id <> OLD.property_id OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'FEE_FIXED: an owner fee cannot be changed, only collected or waived' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER owner_fee_guard BEFORE UPDATE ON property.owner_fees FOR EACH ROW EXECUTE FUNCTION property.owner_fee_guard();
--> statement-breakpoint
CREATE TRIGGER owner_fee_no_delete BEFORE DELETE ON property.owner_fees FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- Owner statements: placement and renewal fees count as fees and are named on the statement.
CREATE OR REPLACE FUNCTION property.issue_owner_statements(p_period text, p_by text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid := platform.require_tenant(); r platform.reconciliations; n integer;
BEGIN
  SELECT x.* INTO r FROM platform.reconciliations x JOIN platform.books b ON b.tenant_id = x.tenant_id AND b.id = x.book_id AND b.kind = 'trust'
    WHERE x.tenant_id = v_tenant AND x.period = p_period AND x.status = 'approved';
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_RECONCILED: approve the reconciliation first' USING ERRCODE = 'check_violation'; END IF;
  WITH l AS (
    SELECT j.party_id, j.subject_id, e.period, e.effective_on, e.entry_no, coalesce(o.kind, e.kind) AS kind,
           coalesce(ol.memo, j.memo) AS memo,
           coalesce(ol.memo, j.memo) IN ('Management fee', 'Placement fee', 'Renewal fee', 'Owner fee') AS is_fee,
           coalesce(ol.memo, j.memo) = 'Late fee' AS is_late, j.credit_minor - j.debit_minor AS net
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
          'what', CASE WHEN kind IN ('allocation', 'fee') AND is_fee THEN memo WHEN kind = 'allocation' AND is_late THEN 'Late fee' WHEN kind = 'allocation' THEN 'Rent' WHEN kind = 'payout' THEN 'Payout to you' ELSE coalesce(memo, 'Adjustment') END
        ) ORDER BY l.effective_on, l.entry_no) FILTER (WHERE l.period = p_period), '[]'::jsonb),
      r.id, p_by
    FROM l JOIN property.properties p ON p.tenant_id = v_tenant AND p.id = l.subject_id
    GROUP BY l.party_id
    HAVING count(*) FILTER (WHERE l.period = p_period) > 0 OR sum(net) <> 0
    ON CONFLICT (tenant_id, owner_party_id, period) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

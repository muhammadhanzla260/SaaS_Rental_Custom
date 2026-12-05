-- Maintenance: work orders, spending approvals (owner above a limit, a second staff member above
-- another), vendor bills, vendor payments that two people approve, and requests for owners to add money.
-- Additive: new tables and functions; the owner statement function learns the maintenance fee.
CREATE TABLE property.work_orders (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  number text NOT NULL,
  property_id uuid NOT NULL,
  lease_id uuid,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description text CHECK (length(description) <= 4000),
  category text NOT NULL CHECK (category IN ('plumbing','electrical','hvac','appliance','roof','pest','landscaping','cleaning','locks','general','other')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('emergency','high','normal','low')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','assigned','scheduled','completed','cancelled')),
  source text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff','tenant','owner','inspection')),
  reported_by_party uuid,
  vendor_party_id uuid,
  estimate_minor bigint CHECK (estimate_minor IS NULL OR estimate_minor >= 0),
  scheduled_on date,
  entry_note text CHECK (length(entry_note) <= 1000),
  completed_at timestamptz,
  completion_note text CHECK (length(completion_note) <= 4000),
  cancel_reason text,
  job_token_hash text UNIQUE,
  job_token_expires timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property.properties (tenant_id, id),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES property.leases (tenant_id, id),
  FOREIGN KEY (tenant_id, vendor_party_id) REFERENCES property.vendors (tenant_id, party_id),
  CHECK (status NOT IN ('assigned','scheduled') OR vendor_party_id IS NOT NULL),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX work_orders_open ON property.work_orders (tenant_id, status) WHERE status NOT IN ('completed','cancelled');
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.work_orders'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.work_orders'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_read('property.work_orders'::regclass, $r$property.owner_has_property(property_id)
  OR (lease_id IS NOT NULL AND property.tenant_has_lease(lease_id)) OR reported_by_party = public.app_portal_tenant()$r$);
--> statement-breakpoint
REVOKE ALL ON property.work_orders FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.work_orders TO rental_app;
--> statement-breakpoint
CREATE TRIGGER work_order_no_delete BEFORE DELETE ON property.work_orders FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- What happened on a job, in order: status changes, notes from staff and the vendor.
CREATE TABLE property.work_order_events (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('created','status','note','estimate','assigned','approval','vendor','bill')),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  by_who text NOT NULL,
  visible_to_tenant boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES property.work_orders (tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX work_order_events_wo ON property.work_order_events (tenant_id, work_order_id, created_at);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.work_order_events'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.work_order_events'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_read('property.work_order_events'::regclass, $r$EXISTS (SELECT 1 FROM property.work_orders w WHERE w.tenant_id = work_order_events.tenant_id
  AND w.id = work_order_events.work_order_id AND (property.owner_has_property(w.property_id)
    OR (visible_to_tenant AND ((w.lease_id IS NOT NULL AND property.tenant_has_lease(w.lease_id)) OR w.reported_by_party = public.app_portal_tenant()))))$r$);
--> statement-breakpoint
REVOKE ALL ON property.work_order_events FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.work_order_events TO rental_app;
--> statement-breakpoint
-- Approval to spend an owner's money: by an owner above the owner limit, by a second staff member above
-- the company limit. One open request per subject and level.
CREATE TABLE property.spend_approvals (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  subject_type text NOT NULL CHECK (subject_type IN ('work_order','bill')),
  subject_id uuid NOT NULL,
  property_id uuid NOT NULL,
  level text NOT NULL CHECK (level IN ('owner','staff')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  what text NOT NULL CHECK (length(what) BETWEEN 1 AND 300),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','cancelled')),
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by text,
  decided_via text CHECK (decided_via IN ('portal','recorded','staff','system')),
  decided_at timestamptz,
  note text CHECK (length(note) <= 1000),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property.properties (tenant_id, id),
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  CHECK (level <> 'staff' OR status <> 'approved' OR decided_by <> requested_by),
  CHECK (decided_via <> 'recorded' OR note IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX spend_approvals_one_open ON property.spend_approvals (tenant_id, subject_type, subject_id, level) WHERE status = 'pending';
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.spend_approvals'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.spend_approvals'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_read('property.spend_approvals'::regclass, $r$level = 'owner' AND property.owner_has_property(property_id)$r$);
--> statement-breakpoint
REVOKE ALL ON property.spend_approvals FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.spend_approvals TO rental_app;
--> statement-breakpoint
CREATE FUNCTION property.spend_approval_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending' THEN RAISE EXCEPTION 'APPROVAL_DECIDED: a decided approval cannot change' USING ERRCODE = 'check_violation'; END IF;
  IF NEW.amount_minor <> OLD.amount_minor OR NEW.subject_id <> OLD.subject_id OR NEW.level <> OLD.level OR NEW.requested_by <> OLD.requested_by THEN
    RAISE EXCEPTION 'APPROVAL_FIXED: cancel it and ask again' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER spend_approval_guard BEFORE UPDATE ON property.spend_approvals FOR EACH ROW EXECUTE FUNCTION property.spend_approval_guard();
--> statement-breakpoint
CREATE TRIGGER spend_approval_no_delete BEFORE DELETE ON property.spend_approvals FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- A vendor's invoice. Paid from the owners' money in trust, by share, plus any maintenance fee.
CREATE TABLE property.vendor_bills (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  vendor_party_id uuid NOT NULL,
  property_id uuid NOT NULL,
  work_order_id uuid,
  invoice_number text CHECK (length(invoice_number) <= 60),
  bill_date date NOT NULL,
  due_on date NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  markup_minor bigint NOT NULL DEFAULT 0 CHECK (markup_minor >= 0),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 300),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('submitted','open','in_batch','paid','void')),
  document_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_by text,
  voided_at timestamptz,
  void_reason text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, vendor_party_id) REFERENCES property.vendors (tenant_id, party_id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property.properties (tenant_id, id),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES property.work_orders (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES property.documents (tenant_id, id),
  CHECK (due_on >= bill_date),
  CHECK ((status = 'void') = (voided_at IS NOT NULL))
);
--> statement-breakpoint
-- The same invoice from the same vendor is never entered twice.
CREATE UNIQUE INDEX vendor_bills_no_duplicate ON property.vendor_bills (tenant_id, vendor_party_id, lower(invoice_number)) WHERE invoice_number IS NOT NULL AND status <> 'void';
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.vendor_bills'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.vendor_bills'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_read('property.vendor_bills'::regclass, $r$status IN ('open','in_batch','paid') AND property.owner_has_property(property_id)$r$);
--> statement-breakpoint
REVOKE ALL ON property.vendor_bills FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.vendor_bills TO rental_app;
--> statement-breakpoint
CREATE FUNCTION property.vendor_bill_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('paid','void') THEN RAISE EXCEPTION 'BILL_FINAL: a paid or void bill cannot change' USING ERRCODE = 'check_violation'; END IF;
  IF OLD.status = 'in_batch' AND (NEW.amount_minor <> OLD.amount_minor OR NEW.markup_minor <> OLD.markup_minor OR NEW.vendor_party_id <> OLD.vendor_party_id OR NEW.property_id <> OLD.property_id) THEN
    RAISE EXCEPTION 'BILL_IN_BATCH: void the payment batch first' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER vendor_bill_guard BEFORE UPDATE ON property.vendor_bills FOR EACH ROW EXECUTE FUNCTION property.vendor_bill_guard();
--> statement-breakpoint
CREATE TRIGGER vendor_bill_no_delete BEFORE DELETE ON property.vendor_bills FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
CREATE TABLE property.vendor_payment_batches (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared','approved','sent','void')),
  total_minor bigint NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  item_count integer NOT NULL DEFAULT 0,
  prepared_by text NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT now(),
  approved_by text,
  approved_at timestamptz,
  sent_by text,
  sent_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (approved_by IS NULL OR approved_by <> prepared_by),
  CHECK (status NOT IN ('approved','sent') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX vendor_payment_batches_one_open ON property.vendor_payment_batches (tenant_id) WHERE status = 'prepared';
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.vendor_payment_batches'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.vendor_payment_batches'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.vendor_payment_batches FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.vendor_payment_batches TO rental_app;
--> statement-breakpoint
GRANT UPDATE (status, total_minor, item_count, approved_by, approved_at, sent_by, sent_at) ON property.vendor_payment_batches TO rental_app;
--> statement-breakpoint
CREATE TABLE property.vendor_payment_items (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL,
  bill_id uuid NOT NULL,
  vendor_party_id uuid NOT NULL,
  property_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  markup_minor bigint NOT NULL DEFAULT 0 CHECK (markup_minor >= 0),
  method text NOT NULL CHECK (method IN ('check','bank_transfer')),
  reference text CHECK (length(reference) <= 60),
  journal_entry_id uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, batch_id, bill_id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES property.vendor_payment_batches (tenant_id, id),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES property.vendor_bills (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.vendor_payment_items'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.vendor_payment_items'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.vendor_payment_items FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.vendor_payment_items TO rental_app;
--> statement-breakpoint
GRANT UPDATE (journal_entry_id, reference) ON property.vendor_payment_items TO rental_app;
--> statement-breakpoint
-- Asking an owner to add money (a repair costs more than they have with us), and recording it when it comes.
CREATE TABLE property.owner_contributions (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL,
  owner_party_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 300),
  work_order_id uuid,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','received','cancelled')),
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  received_minor bigint CHECK (received_minor > 0),
  received_method text CHECK (received_method IN ('check','transfer_in','ach','money_order','cashiers_check')),
  received_by text,
  received_at timestamptz,
  journal_entry_id uuid,
  cleared boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property.properties (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_party_id) REFERENCES public.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES property.work_orders (tenant_id, id),
  CHECK ((status = 'received') = (received_at IS NOT NULL AND received_minor IS NOT NULL))
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.owner_contributions'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.owner_contributions'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_read('property.owner_contributions'::regclass, $r$owner_party_id = public.app_portal_owner()$r$);
--> statement-breakpoint
REVOKE ALL ON property.owner_contributions FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.owner_contributions TO rental_app;
--> statement-breakpoint
CREATE TRIGGER owner_contribution_no_delete BEFORE DELETE ON property.owner_contributions FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- The vendor job link: finds the workspace and job from the secret in the link, nothing else.
CREATE FUNCTION property.job_for_token(p_hash text) RETURNS TABLE (tenant_id uuid, work_order_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT w.tenant_id, w.id FROM property.work_orders w
  WHERE w.job_token_hash = p_hash AND w.job_token_expires > now() AND w.status IN ('assigned','scheduled','completed')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.job_for_token(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.job_for_token(text) TO rental_app;
--> statement-breakpoint
-- Owner statements: the maintenance fee counts as a fee; repairs are listed by their memo.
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
           coalesce(ol.memo, j.memo) IN ('Management fee', 'Placement fee', 'Renewal fee', 'Owner fee', 'Maintenance fee') AS is_fee,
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
      coalesce(-sum(net) FILTER (WHERE l.period = p_period AND kind IN ('allocation', 'fee', 'vendor_payment') AND is_fee), 0),
      coalesce(-sum(net) FILTER (WHERE l.period = p_period AND kind = 'payout'), 0),
      coalesce(sum(net) FILTER (WHERE l.period = p_period AND kind NOT IN ('allocation', 'payout') AND NOT (kind IN ('fee', 'vendor_payment') AND is_fee IS TRUE)), 0),
      sum(net),
      coalesce(jsonb_agg(jsonb_build_object('date', l.effective_on, 'property', p.name, 'amount', net,
          'what', CASE WHEN kind IN ('allocation', 'fee', 'vendor_payment') AND is_fee THEN memo WHEN kind = 'allocation' AND is_late THEN 'Late fee' WHEN kind = 'allocation' THEN 'Rent' WHEN kind = 'payout' THEN 'Payout to you' ELSE coalesce(memo, 'Adjustment') END
        ) ORDER BY l.effective_on, l.entry_no) FILTER (WHERE l.period = p_period), '[]'::jsonb),
      r.id, p_by
    FROM l JOIN property.properties p ON p.tenant_id = v_tenant AND p.id = l.subject_id
    GROUP BY l.party_id
    HAVING count(*) FILTER (WHERE l.period = p_period) > 0 OR sum(net) <> 0
    ON CONFLICT (tenant_id, owner_party_id, period) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

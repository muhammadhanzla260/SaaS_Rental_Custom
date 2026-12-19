-- Closing the gaps against the M&G business plan: owner onboarding (comps, proposal, authority,
-- reserve, inspection, approval for marketing), repair operations (on-call, acknowledgement target,
-- backup vendor, arrival, tenant confirmation), turnover (keys, possession, meters, wear vs damage,
-- re-list approval), leasing deadlines and accommodation requests, reopening a month, disputes, and
-- the brokerage compliance records (licenses, supervision, complaints, notice deliveries, legal holds).

-- A checklist with evidence: one person ticks the items (with a note or a document), a different
-- person approves it. Used for owner onboarding ("approved for marketing") and turnover ("approved to re-list").
CREATE TABLE property.checklists (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('owner_onboarding','turnover')),
  subject_type text NOT NULL CHECK (subject_type IN ('property','unit')),
  subject_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  items jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','approved')),
  approved_by text,
  approved_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((status = 'approved') = (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX checklists_open_subject ON property.checklists (tenant_id, kind, subject_id) WHERE status = 'open';
--> statement-breakpoint
CREATE INDEX checklists_subject ON property.checklists (tenant_id, subject_id, kind, created_at);
--> statement-breakpoint
CREATE FUNCTION property.checklist_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'approved' THEN
    RAISE EXCEPTION 'An approved checklist cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER checklist_guard BEFORE UPDATE ON property.checklists FOR EACH ROW EXECUTE FUNCTION property.checklist_guard();
--> statement-breakpoint

-- Comparable rentals behind a rent recommendation (entered by hand from MLS or listing sites).
CREATE TABLE property.rent_comps (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL,
  address text NOT NULL CHECK (length(address) BETWEEN 3 AND 300),
  beds numeric(3,1),
  baths numeric(3,1),
  sqft integer CHECK (sqft IS NULL OR sqft BETWEEN 100 AND 50000),
  rent_minor bigint NOT NULL CHECK (rent_minor > 0),
  status text NOT NULL DEFAULT 'leased' CHECK (status IN ('leased','listed')),
  source text CHECK (source IS NULL OR length(source) <= 120),
  seen_on date NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, lead_id) REFERENCES property.owner_leads (tenant_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX rent_comps_lead ON property.rent_comps (tenant_id, lead_id);
--> statement-breakpoint
ALTER TABLE property.owner_leads
  ADD COLUMN beds numeric(3,1), ADD COLUMN baths numeric(3,1), ADD COLUMN sqft integer CHECK (sqft IS NULL OR sqft BETWEEN 100 AND 50000),
  ADD COLUMN recommended_rent_minor bigint CHECK (recommended_rent_minor IS NULL OR recommended_rent_minor > 0),
  ADD COLUMN make_ready_minor bigint CHECK (make_ready_minor IS NULL OR make_ready_minor >= 0),
  ADD COLUMN make_ready_days integer CHECK (make_ready_days IS NULL OR make_ready_days BETWEEN 0 AND 365),
  ADD COLUMN make_ready_note text CHECK (make_ready_note IS NULL OR length(make_ready_note) <= 2000),
  ADD COLUMN proposal jsonb,
  ADD COLUMN proposal_file_id uuid,
  ADD COLUMN iabs_given_at timestamptz;
--> statement-breakpoint
GRANT UPDATE (beds, baths, sqft, recommended_rent_minor, make_ready_minor, make_ready_days, make_ready_note, proposal, proposal_file_id, iabs_given_at) ON property.owner_leads TO rental_app;
--> statement-breakpoint

-- Condition records: at onboarding, move-in, move-out or a routine visit. Final ones cannot change,
-- so a move-out can always be compared with the move-in it is measured against.
CREATE TABLE property.inspections (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL,
  unit_id uuid,
  lease_id uuid,
  kind text NOT NULL CHECK (kind IN ('onboarding','move_in','move_out','routine')),
  inspected_on date NOT NULL,
  areas jsonb NOT NULL DEFAULT '[]',
  safety jsonb NOT NULL DEFAULT '[]',
  meters jsonb NOT NULL DEFAULT '{}',
  keys integer CHECK (keys IS NULL OR keys BETWEEN 0 AND 100),
  notes text CHECK (notes IS NULL OR length(notes) <= 4000),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','final')),
  inspected_by text NOT NULL,
  finalized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property.properties (tenant_id, id),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES property.leases (tenant_id, id),
  CHECK ((status = 'final') = (finalized_at IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX inspections_property ON property.inspections (tenant_id, property_id, inspected_on DESC);
--> statement-breakpoint
CREATE INDEX inspections_lease ON property.inspections (tenant_id, lease_id, kind) WHERE lease_id IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION property.inspection_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'final' THEN
    RAISE EXCEPTION 'A final inspection cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER inspection_guard BEFORE UPDATE ON property.inspections FOR EACH ROW EXECUTE FUNCTION property.inspection_guard();
--> statement-breakpoint

-- Repairs: who is on call, the acknowledgement target, escalation, a backup vendor, arrival and work
-- done, and the tenant's confirmation.
CREATE TABLE property.on_call_shifts (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  phone text CHECK (phone IS NULL OR length(phone) <= 40),
  note text CHECK (note IS NULL OR length(note) <= 300),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (ends_on >= starts_on)
);
--> statement-breakpoint
CREATE INDEX on_call_dates ON property.on_call_shifts (tenant_id, starts_on, ends_on);
--> statement-breakpoint
ALTER TABLE property.work_orders
  ADD COLUMN after_hours boolean NOT NULL DEFAULT false,
  ADD COLUMN ack_due_at timestamptz,
  ADD COLUMN acknowledged_at timestamptz,
  ADD COLUMN acknowledged_by text,
  ADD COLUMN escalated_at timestamptz,
  ADD COLUMN backup_vendor_party_id uuid,
  ADD COLUMN vendor_arrived_at timestamptz,
  ADD COLUMN work_done_at timestamptz,
  ADD COLUMN work_done_note text CHECK (work_done_note IS NULL OR length(work_done_note) <= 2000),
  ADD COLUMN tenant_confirmation text CHECK (tenant_confirmation IS NULL OR tenant_confirmation IN ('fixed','not_fixed')),
  ADD COLUMN tenant_confirmed_at timestamptz,
  ADD COLUMN tenant_feedback text CHECK (tenant_feedback IS NULL OR length(tenant_feedback) <= 1000),
  ADD COLUMN owner_reply_due_at timestamptz,
  ADD COLUMN owner_escalated_at timestamptz,
  ADD COLUMN reopened_count integer NOT NULL DEFAULT 0;
--> statement-breakpoint
GRANT UPDATE (after_hours, ack_due_at, acknowledged_at, acknowledged_by, escalated_at, backup_vendor_party_id, vendor_arrived_at, work_done_at, work_done_note,
  tenant_confirmation, tenant_confirmed_at, tenant_feedback, owner_reply_due_at, owner_escalated_at, reopened_count) ON property.work_orders TO rental_app;
--> statement-breakpoint
CREATE INDEX work_orders_ack_due ON property.work_orders (tenant_id, ack_due_at) WHERE acknowledged_at IS NULL;
--> statement-breakpoint

-- Move-out: keys back, possession, the move-out inspection.
ALTER TABLE property.deposit_dispositions
  ADD COLUMN keys_returned integer CHECK (keys_returned IS NULL OR keys_returned BETWEEN 0 AND 100),
  ADD COLUMN keys_returned_on date,
  ADD COLUMN possession_confirmed_at timestamptz,
  ADD COLUMN possession_by text,
  ADD COLUMN possession_note text CHECK (possession_note IS NULL OR length(possession_note) <= 500);
--> statement-breakpoint
GRANT UPDATE (keys_returned, keys_returned_on, possession_confirmed_at, possession_by, possession_note) ON property.deposit_dispositions TO rental_app;
--> statement-breakpoint

-- Leasing deadlines: a decision is due within the set days; a declined applicant's fee refund (where
-- one is owed) has a due date and is recorded when sent.
ALTER TABLE property.applications
  ADD COLUMN decision_due_on date,
  ADD COLUMN fee_refund_due_on date,
  ADD COLUMN fee_refunded_at timestamptz,
  ADD COLUMN fee_refund_note text CHECK (fee_refund_note IS NULL OR length(fee_refund_note) <= 300);
--> statement-breakpoint
GRANT UPDATE (decision_due_on, fee_refund_due_on, fee_refunded_at, fee_refund_note) ON property.applications TO rental_app;
--> statement-breakpoint
UPDATE property.applications SET decision_due_on = (created_at::date + 7) WHERE decision_due_on IS NULL;
--> statement-breakpoint
ALTER TABLE property.move_in_checklists
  ADD COLUMN keys_issued integer CHECK (keys_issued IS NULL OR keys_issued BETWEEN 0 AND 100),
  ADD COLUMN access_codes_sealed text,
  ADD COLUMN utilities jsonb NOT NULL DEFAULT '[]';
--> statement-breakpoint
GRANT UPDATE (keys_issued, access_codes_sealed, utilities) ON property.move_in_checklists TO rental_app;
--> statement-breakpoint

-- Requests for a reasonable accommodation or modification. The request and its supporting records
-- are seen only by people with the sensitive-records permission (enforced in the app); the decision
-- and its date are kept for the file.
CREATE TABLE property.accommodation_requests (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  party_id uuid NOT NULL,
  application_id uuid,
  lease_id uuid,
  kind text NOT NULL CHECK (kind IN ('accommodation','modification')),
  request text NOT NULL CHECK (length(request) BETWEEN 3 AND 4000),
  received_on date NOT NULL,
  response_due_on date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','info_requested','approved','alternative','denied','withdrawn')),
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 4000),
  decided_by text,
  decided_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.customers (tenant_id, id),
  CHECK (status IN ('open','info_requested') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status NOT IN ('alternative','denied') OR decision_note IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX accommodation_open ON property.accommodation_requests (tenant_id, status, response_due_on);
--> statement-breakpoint

-- Reopening an approved month: one person asks with a reason, a different person approves. The approved
-- figures are kept in the reopen record, then the month is prepared and approved again. Owner
-- statements already sent stay as sent; a correction shows on the next statement.
CREATE TABLE platform.reconciliation_reopens (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  book_id uuid NOT NULL,
  period char(7) NOT NULL,
  reconciliation_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 10 AND 2000),
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','refused')),
  approved_by text,
  approved_at timestamptz,
  snapshot jsonb,
  PRIMARY KEY (tenant_id, id),
  CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CHECK (status = 'requested' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX reconciliation_reopens_pending ON platform.reconciliation_reopens (tenant_id, reconciliation_id) WHERE status = 'requested';
--> statement-breakpoint
CREATE FUNCTION platform.approve_reconciliation_reopen(p_id uuid, p_by text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid := platform.require_tenant(); q platform.reconciliation_reopens; r platform.reconciliations;
BEGIN
  SELECT * INTO q FROM platform.reconciliation_reopens WHERE tenant_id = v_tenant AND id = p_id FOR UPDATE;
  IF NOT FOUND OR q.status <> 'requested' THEN RAISE EXCEPTION 'NOT_FOUND: nothing waiting for approval' USING ERRCODE = 'check_violation'; END IF;
  IF q.requested_by = p_by THEN RAISE EXCEPTION 'SECOND_PERSON: someone else must approve' USING ERRCODE = 'check_violation'; END IF;
  PERFORM 1 FROM platform.books WHERE tenant_id = v_tenant AND id = q.book_id FOR UPDATE;
  SELECT * INTO r FROM platform.reconciliations WHERE tenant_id = v_tenant AND id = q.reconciliation_id;
  IF NOT FOUND OR r.status <> 'approved' THEN RAISE EXCEPTION 'NOT_FOUND: the month is not approved' USING ERRCODE = 'check_violation'; END IF;
  -- Only the latest approved month can reopen: later months were measured against it.
  IF EXISTS (SELECT 1 FROM platform.reconciliations WHERE tenant_id = v_tenant AND book_id = q.book_id AND period > q.period AND status = 'approved') THEN
    RAISE EXCEPTION 'LATER_MONTH: reopen the later months first' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE platform.reconciliation_reopens SET status = 'approved', approved_by = p_by, approved_at = now(), snapshot = to_jsonb(r) WHERE tenant_id = v_tenant AND id = p_id;
  -- Back to prepared (same row, so statements already issued still point at it); approving again recomputes.
  UPDATE platform.reconciliations SET status = 'prepared', approved_by = NULL, approved_at = NULL WHERE tenant_id = v_tenant AND id = r.id;
  UPDATE platform.ledger_periods SET status = 'open', closed_by = NULL, closed_at = NULL
    WHERE tenant_id = v_tenant AND book_id = q.book_id AND period = q.period AND status = 'closed';
END $$;
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.reconciliation_reopens'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('platform.reconciliation_reopens'::regclass);
--> statement-breakpoint
REVOKE ALL ON platform.reconciliation_reopens FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON platform.reconciliation_reopens TO rental_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION platform.approve_reconciliation_reopen(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION platform.approve_reconciliation_reopen(uuid, text) TO rental_app;
--> statement-breakpoint

-- Disputes from an owner or tenant about a charge, payment, statement, deposit or repair.
CREATE TABLE property.disputes (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  party_id uuid NOT NULL,
  subject text NOT NULL CHECK (subject IN ('charge','payment','statement','deposit','repair','other')),
  property_id uuid,
  amount_minor bigint CHECK (amount_minor IS NULL OR amount_minor >= 0),
  summary text NOT NULL CHECK (length(summary) BETWEEN 3 AND 4000),
  received_on date NOT NULL,
  response_due_on date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','rejected')),
  resolution text CHECK (resolution IS NULL OR length(resolution) <= 4000),
  resolved_by text,
  resolved_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.customers (tenant_id, id),
  CHECK (status = 'open' OR (resolution IS NOT NULL AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL))
);
--> statement-breakpoint

-- Brokerage records: licenses, entity filings, assumed names and insurance, with expiry dates.
CREATE TABLE property.license_records (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('broker_license','sales_license','entity_license','assumed_name','entity_filing','eo_insurance','liability_insurance','other')),
  holder text NOT NULL CHECK (length(holder) BETWEEN 2 AND 200),
  number text CHECK (number IS NULL OR length(number) <= 80),
  issued_on date,
  expires_on date,
  document_id uuid,
  note text CHECK (note IS NULL OR length(note) <= 1000),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
--> statement-breakpoint
-- Who supervises whom, and what each person may do (written supervisory authority).
CREATE TABLE property.supervision (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('designated_broker','supervising_broker','sales_agent','property_manager','assistant','bookkeeper')),
  supervisor_user_id text,
  license_number text CHECK (license_number IS NULL OR length(license_number) <= 80),
  duties text NOT NULL CHECK (length(duties) BETWEEN 3 AND 2000),
  starts_on date NOT NULL,
  ends_on date,
  document_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (supervisor_user_id IS NULL OR supervisor_user_id <> user_id),
  CHECK (ends_on IS NULL OR ends_on >= starts_on)
);
--> statement-breakpoint
-- Complaints and regulator requests, with the response deadline and what was done.
CREATE TABLE property.complaints (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('tenant','owner','applicant','neighbor','trec','other_regulator','other')),
  from_name text NOT NULL CHECK (length(from_name) BETWEEN 1 AND 200),
  party_id uuid,
  summary text NOT NULL CHECK (length(summary) BETWEEN 3 AND 4000),
  received_on date NOT NULL,
  response_due_on date NOT NULL,
  assigned_to text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','responded','closed')),
  response text CHECK (response IS NULL OR length(response) <= 4000),
  responded_on date,
  corrective_action text CHECK (corrective_action IS NULL OR length(corrective_action) <= 4000),
  closed_by text,
  closed_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (status = 'open' OR (response IS NOT NULL AND responded_on IS NOT NULL)),
  CHECK (status <> 'closed' OR (closed_by IS NOT NULL AND closed_at IS NOT NULL))
);
--> statement-breakpoint
-- Proof a required notice was given: Information About Brokerage Services, the Consumer Protection
-- Notice, or another disclosure, to whom, when and how.
CREATE TABLE property.notice_deliveries (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  notice text NOT NULL CHECK (notice IN ('iabs','consumer_protection','fair_housing','lead_paint','flood','other')),
  to_name text NOT NULL CHECK (length(to_name) BETWEEN 1 AND 200),
  party_id uuid,
  lead_id uuid,
  method text NOT NULL CHECK (method IN ('email','in_person','website','mail','portal')),
  given_on date NOT NULL,
  note text CHECK (note IS NULL OR length(note) <= 500),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
--> statement-breakpoint
-- A legal hold stops records about a subject being removed while it is in place; disposals are logged.
CREATE TABLE property.legal_holds (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  subject_type text NOT NULL CHECK (subject_type IN ('property','lease','party','workspace')),
  subject_id uuid,
  reason text NOT NULL CHECK (length(reason) BETWEEN 3 AND 1000),
  placed_by text NOT NULL,
  placed_at timestamptz NOT NULL DEFAULT now(),
  released_by text,
  released_at timestamptz,
  release_note text CHECK (release_note IS NULL OR length(release_note) <= 1000),
  PRIMARY KEY (tenant_id, id),
  CHECK ((released_at IS NULL) = (released_by IS NULL))
);
--> statement-breakpoint
CREATE TABLE property.disposal_log (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  what text NOT NULL CHECK (length(what) BETWEEN 3 AND 500),
  records_from date,
  records_to date,
  method text NOT NULL CHECK (method IN ('shredded','deleted','returned','other')),
  disposed_on date NOT NULL,
  disposed_by text NOT NULL,
  witness text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
--> statement-breakpoint
-- Removing a document about a subject on hold is refused.
CREATE FUNCTION property.legal_hold_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.removed_at IS NOT NULL AND OLD.removed_at IS NULL AND EXISTS (
       SELECT 1 FROM property.legal_holds h WHERE h.tenant_id = NEW.tenant_id AND h.released_at IS NULL
         AND (h.subject_type = 'workspace' OR h.subject_id = NEW.subject_id OR h.subject_id = NEW.property_id)) THEN
    RAISE EXCEPTION 'LEGAL_HOLD: this record is under a legal hold and cannot be removed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER documents_legal_hold BEFORE UPDATE ON property.documents FOR EACH ROW EXECUTE FUNCTION property.legal_hold_guard();
--> statement-breakpoint
-- A workspace under a legal hold cannot be purged, whatever the retention override says.
CREATE OR REPLACE FUNCTION property.retention_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM property.legal_holds h WHERE h.tenant_id = OLD.id AND h.released_at IS NULL) THEN
    RAISE EXCEPTION 'LEGAL_HOLD: this workspace has records under a legal hold' USING ERRCODE = 'check_violation';
  END IF;
  IF coalesce(current_setting('app.retention_override', true), '') = 'on' THEN RETURN OLD; END IF;
  IF EXISTS (SELECT 1 FROM platform.journal_entries e WHERE e.tenant_id = OLD.id AND e.posted_at > now() - interval '4 years') THEN
    RAISE EXCEPTION 'RETENTION: this workspace has trust records from the last four years; they must be kept' USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.checklists'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.checklists'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.checklists FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.checklists TO rental_app;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.rent_comps'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.rent_comps'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.rent_comps FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.rent_comps TO rental_app;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.inspections'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.inspections'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.inspections FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.inspections TO rental_app;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.on_call_shifts'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.on_call_shifts'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.on_call_shifts FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.on_call_shifts TO rental_app;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.accommodation_requests'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.accommodation_requests'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.accommodation_requests FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.accommodation_requests TO rental_app;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.disputes'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.disputes'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.disputes FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.disputes TO rental_app;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.license_records'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.license_records'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.license_records FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.license_records TO rental_app;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.supervision'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.supervision'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.supervision FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.supervision TO rental_app;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.complaints'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.complaints'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.complaints FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.complaints TO rental_app;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.notice_deliveries'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.notice_deliveries'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.notice_deliveries FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.notice_deliveries TO rental_app;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.legal_holds'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.legal_holds'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.legal_holds FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.legal_holds TO rental_app;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.disposal_log'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.disposal_log'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.disposal_log FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.disposal_log TO rental_app;
--> statement-breakpoint
GRANT DELETE ON property.rent_comps, property.on_call_shifts TO rental_app;

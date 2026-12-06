-- Running the business (M&G plan pages 1, 7, 9, 10): owner leads from inquiry to signed agreement,
-- the date each payment was deposited (TREC: by the close of the second working day after receipt),
-- the date a listing first went to market (for days on market), and the compliance review calendar.

CREATE TABLE property.owner_leads (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email text CHECK (email IS NULL OR length(email) <= 200),
  phone text CHECK (phone IS NULL OR length(phone) <= 40),
  property_address text CHECK (property_address IS NULL OR length(property_address) <= 300),
  homes integer NOT NULL DEFAULT 1 CHECK (homes BETWEEN 1 AND 500),
  source text NOT NULL DEFAULT 'other' CHECK (source IN ('agent','investor','existing','website','other')),
  referred_by text CHECK (referred_by IS NULL OR length(referred_by) <= 120),
  stage text NOT NULL DEFAULT 'inquiry' CHECK (stage IN ('inquiry','consultation','proposal','signed','lost')),
  rent_estimate_minor bigint CHECK (rent_estimate_minor IS NULL OR rent_estimate_minor >= 0),
  notes text CHECK (notes IS NULL OR length(notes) <= 4000),
  lost_reason text CHECK (lost_reason IS NULL OR length(lost_reason) <= 500),
  owner_party_id uuid,
  consultation_at timestamptz,
  proposal_at timestamptz,
  signed_at timestamptz,
  lost_at timestamptz,
  referral_asked_at timestamptz,
  assigned_to text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_party_id) REFERENCES public.customers (tenant_id, id),
  CHECK ((stage = 'signed') = (signed_at IS NOT NULL)),
  CHECK ((stage = 'lost') = (lost_at IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX owner_leads_stage ON property.owner_leads (tenant_id, stage, created_at);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.owner_leads'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.owner_leads'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.owner_leads FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.owner_leads TO rental_app;
--> statement-breakpoint

-- Deposit dates. A processor payment lands in trust by itself, so it counts as deposited the day it
-- arrives. A written agreement for other timing is recorded as the exception and not flagged.
ALTER TABLE property.receipts ADD COLUMN deposited_on date, ADD COLUMN deposit_note text CHECK (deposit_note IS NULL OR length(deposit_note) <= 500),
  ADD COLUMN deposit_exception text CHECK (deposit_exception IS NULL OR length(deposit_exception) <= 500);
--> statement-breakpoint
UPDATE property.receipts SET deposited_on = (received_at AT TIME ZONE coalesce((SELECT timezone FROM public.tenants t WHERE t.id = receipts.tenant_id), 'UTC'))::date
  WHERE source = 'processor';
--> statement-breakpoint
UPDATE property.receipts SET deposited_on = (coalesce(cleared_at, returned_at) AT TIME ZONE coalesce((SELECT timezone FROM public.tenants t WHERE t.id = receipts.tenant_id), 'UTC'))::date,
  deposit_note = 'Recorded before deposit dates were kept; the clearing date is used.'
  WHERE source = 'manual' AND status IN ('cleared','returned');
--> statement-breakpoint
GRANT UPDATE (deposited_on, deposit_note, deposit_exception) ON property.receipts TO rental_app;
--> statement-breakpoint
CREATE INDEX receipts_not_deposited ON property.receipts (tenant_id, received_at) WHERE deposited_on IS NULL;
--> statement-breakpoint

ALTER TABLE property.listings ADD COLUMN published_at timestamptz;
--> statement-breakpoint
UPDATE property.listings SET published_at = updated_at WHERE status IN ('published','closed');
--> statement-breakpoint
GRANT UPDATE (published_at) ON property.listings TO rental_app;
--> statement-breakpoint

-- One row per review. Recurring reviews carry their period (2026-W49, 2026-12, 2026-Q4) and event
-- reviews carry what they are about (a listing before marketing, a lease before move-in).
CREATE TABLE property.compliance_reviews (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('before_marketing','before_move_in','weekly','monthly','quarterly','renewal','complaint','other')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  period text CHECK (period IS NULL OR period ~ '^\d{4}-(W\d{2}|\d{2}|Q[1-4])$'),
  subject_type text CHECK (subject_type IS NULL OR subject_type IN ('listing','lease','property')),
  subject_id uuid,
  due_on date NOT NULL,
  checklist jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','prepared','approved')),
  preparer text,
  prepared_at timestamptz,
  findings text CHECK (findings IS NULL OR length(findings) <= 4000),
  corrective_action text CHECK (corrective_action IS NULL OR length(corrective_action) <= 4000),
  corrective_due_on date,
  corrected_on date,
  approved_by text,
  approved_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((status = 'approved') = (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK (status = 'open' OR (preparer IS NOT NULL AND prepared_at IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX compliance_reviews_period ON property.compliance_reviews (tenant_id, kind, period) WHERE period IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX compliance_reviews_subject ON property.compliance_reviews (tenant_id, kind, subject_id) WHERE subject_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX compliance_reviews_due ON property.compliance_reviews (tenant_id, status, due_on);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.compliance_reviews'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.compliance_reviews'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.compliance_reviews FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.compliance_reviews TO rental_app;
--> statement-breakpoint
-- An approved review is the broker's signed record: only the date a corrective action was finished may
-- be filled in afterwards.
CREATE FUNCTION property.compliance_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'approved' AND (NEW.status, NEW.title, NEW.due_on, NEW.checklist, NEW.preparer, NEW.findings, NEW.corrective_action, NEW.corrective_due_on, NEW.approved_by, NEW.approved_at)
      IS DISTINCT FROM (OLD.status, OLD.title, OLD.due_on, OLD.checklist, OLD.preparer, OLD.findings, OLD.corrective_action, OLD.corrective_due_on, OLD.approved_by, OLD.approved_at)
    OR (OLD.corrected_on IS NOT NULL AND NEW.corrected_on IS DISTINCT FROM OLD.corrected_on) THEN
    RAISE EXCEPTION 'An approved compliance review cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER compliance_review_guard BEFORE UPDATE ON property.compliance_reviews FOR EACH ROW EXECUTE FUNCTION property.compliance_review_guard();

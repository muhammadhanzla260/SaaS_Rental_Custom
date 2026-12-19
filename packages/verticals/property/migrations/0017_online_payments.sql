-- Money in: online rent payments through a processor slot (a test processor until one is chosen),
-- autopay with recorded consent, and the bounced-payment rules (returned-payment fee, autopay pause,
-- certified funds only after repeated returns). Additive: new tables, new columns, one wider check.
ALTER TABLE property.charges DROP CONSTRAINT charges_code_check;
--> statement-breakpoint
ALTER TABLE property.charges ADD CONSTRAINT charges_code_check CHECK (code IN ('rent','deposit','late_fee','returned_fee'));
--> statement-breakpoint
ALTER TABLE property.leases ADD COLUMN certified_funds_only boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE property.leases ADD COLUMN certified_funds_note text CHECK (length(certified_funds_note) <= 500);
--> statement-breakpoint
-- One processor per workspace. The webhook secret is sealed with the platform key.
CREATE TABLE property.payment_gateways (
  tenant_id uuid NOT NULL PRIMARY KEY REFERENCES public.tenants (id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('test')),
  enabled boolean NOT NULL DEFAULT true,
  secret_enc text NOT NULL,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.payment_gateways'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.payment_gateways'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.payment_gateways FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.payment_gateways TO rental_app;
--> statement-breakpoint
CREATE TABLE property.autopay_enrollments (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  lease_id uuid NOT NULL,
  party_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','cancelled')),
  day_of_month int NOT NULL CHECK (day_of_month BETWEEN 1 AND 28),
  max_minor bigint NOT NULL CHECK (max_minor > 0),
  method_label text NOT NULL CHECK (length(method_label) BETWEEN 1 AND 60),
  method_token text NOT NULL,
  consent_text text NOT NULL,
  consented_at timestamptz NOT NULL DEFAULT now(),
  consent_ip text,
  paused_reason text,
  last_period text CHECK (last_period ~ '^\d{4}-\d{2}$'),
  cancelled_at timestamptz,
  cancelled_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES property.leases (tenant_id, id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX autopay_one_per_lease ON property.autopay_enrollments (tenant_id, lease_id) WHERE status <> 'cancelled';
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.autopay_enrollments'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.autopay_enrollments'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_read('property.autopay_enrollments'::regclass, 'property.tenant_has_lease(lease_id)');
--> statement-breakpoint
REVOKE ALL ON property.autopay_enrollments FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.autopay_enrollments TO rental_app;
--> statement-breakpoint
-- The consent record never changes; only the state does.
GRANT UPDATE (status, paused_reason, last_period, cancelled_at, cancelled_by, updated_at) ON property.autopay_enrollments TO rental_app;
--> statement-breakpoint
CREATE TRIGGER autopay_no_delete BEFORE DELETE ON property.autopay_enrollments FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- Each online payment from start to finish. The processor's reference ties webhooks back to it.
CREATE TABLE property.payment_requests (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  lease_id uuid NOT NULL,
  party_id uuid,
  provider text NOT NULL,
  ref text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  fee_minor bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  fee_payer text NOT NULL CHECK (fee_payer IN ('tenant','company')),
  status text NOT NULL DEFAULT 'started' CHECK (status IN ('started','pending','settled','returned','failed','cancelled')),
  autopay_id uuid,
  period text,
  receipt_id uuid,
  failure text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, provider, ref),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES property.leases (tenant_id, id)
);
--> statement-breakpoint
-- Autopay never takes two payments for the same month.
CREATE UNIQUE INDEX payment_requests_autopay_period ON property.payment_requests (tenant_id, autopay_id, period) WHERE autopay_id IS NOT NULL;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.payment_requests'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.payment_requests'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_read('property.payment_requests'::regclass, 'property.tenant_has_lease(lease_id)');
--> statement-breakpoint
REVOKE ALL ON property.payment_requests FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.payment_requests TO rental_app;
--> statement-breakpoint
GRANT UPDATE (status, receipt_id, failure, updated_at) ON property.payment_requests TO rental_app;
--> statement-breakpoint
CREATE TRIGGER payment_request_no_delete BEFORE DELETE ON property.payment_requests FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();

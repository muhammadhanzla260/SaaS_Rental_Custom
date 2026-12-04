-- C4: driver documents (KYC). A document belongs to a customer (reused across bookings) or, for an
-- additional driver without a customer record, to one booking's driver. Numbers are stored encrypted
-- by the app (number_enc) with the last 4 for display; images are private files (purpose 'kyc') served
-- only through a permission-checked, audited route.
CREATE TABLE cars.driver_documents (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  customer_id uuid,
  reservation_driver_id uuid,
  kind text NOT NULL,
  number_enc text,
  number_last4 text,
  issuing_country char(2),
  full_name text,
  date_of_birth date,
  issued_on date,
  expires_on date,
  front_file_id uuid,
  back_file_id uuid,
  status text NOT NULL DEFAULT 'pending',
  source text NOT NULL DEFAULT 'counter',
  verified_by_user_id text,
  verified_at timestamptz,
  rejection_reason text,
  superseded_at timestamptz,
  created_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES public.customers (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, reservation_driver_id) REFERENCES cars.reservation_drivers (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, front_file_id) REFERENCES public.files (tenant_id, id) ON DELETE SET NULL (front_file_id),
  FOREIGN KEY (tenant_id, back_file_id) REFERENCES public.files (tenant_id, id) ON DELETE SET NULL (back_file_id),
  CONSTRAINT driver_documents_owner CHECK (customer_id IS NOT NULL OR reservation_driver_id IS NOT NULL),
  CONSTRAINT driver_documents_kind CHECK (kind IN ('emirates_id','passport','uae_licence','home_licence','idp','visa','qid','qatar_licence','oman_id','oman_licence','other')),
  CONSTRAINT driver_documents_status CHECK (status IN ('pending','verified','rejected')),
  CONSTRAINT driver_documents_source CHECK (source IN ('counter','link','agent')),
  CONSTRAINT driver_documents_rejected CHECK (status <> 'rejected' OR rejection_reason IS NOT NULL),
  CONSTRAINT driver_documents_last4 CHECK (number_last4 IS NULL OR length(number_last4) <= 4),
  CONSTRAINT driver_documents_dates CHECK (expires_on IS NULL OR issued_on IS NULL OR expires_on >= issued_on)
);
--> statement-breakpoint
CREATE INDEX driver_documents_customer ON cars.driver_documents (tenant_id, customer_id, kind) WHERE superseded_at IS NULL;
--> statement-breakpoint
CREATE INDEX driver_documents_driver ON cars.driver_documents (tenant_id, reservation_driver_id, kind) WHERE superseded_at IS NULL;
--> statement-breakpoint
CREATE INDEX driver_documents_expiry ON cars.driver_documents (tenant_id, expires_on) WHERE superseded_at IS NULL AND status = 'verified';
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.driver_documents'::regclass);

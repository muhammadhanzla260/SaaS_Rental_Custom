-- Leasing: public listings, rental applications with recorded disclosures and screening consent, a
-- screening slot and an e-sign slot (test providers until real ones are chosen), lease disclosures
-- that must be acknowledged before move-in, and a move-in checklist. Additive: new tables only.
CREATE TABLE property.disclosures (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  stage text NOT NULL CHECK (stage IN ('application','lease')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  version int NOT NULL DEFAULT 1,
  active boolean NOT NULL DEFAULT true,
  sort int NOT NULL DEFAULT 0,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.disclosures'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.disclosures'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_read('property.disclosures'::regclass, 'active');
--> statement-breakpoint
REVOKE ALL ON property.disclosures FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.disclosures TO rental_app;
--> statement-breakpoint
CREATE TABLE property.listings (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,79}$'),
  property_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','closed')),
  headline text NOT NULL CHECK (length(headline) BETWEEN 3 AND 120),
  description text CHECK (length(description) <= 8000),
  rent_minor bigint NOT NULL CHECK (rent_minor > 0),
  deposit_minor bigint NOT NULL DEFAULT 0 CHECK (deposit_minor >= 0),
  application_fee_minor bigint NOT NULL DEFAULT 0 CHECK (application_fee_minor >= 0),
  available_on date,
  beds numeric(3,1), baths numeric(3,1), sqft int CHECK (sqft IS NULL OR sqft > 0),
  pets text CHECK (length(pets) <= 300),
  photo_file_ids uuid[] NOT NULL DEFAULT '{}',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, slug),
  FOREIGN KEY (tenant_id, unit_id, property_id) REFERENCES property.units (tenant_id, id, property_id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.listings'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.listings'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.listings FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.listings TO rental_app;
--> statement-breakpoint
CREATE TABLE property.applications (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  number text NOT NULL,
  listing_id uuid NOT NULL,
  property_id uuid NOT NULL,
  party_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','screening','approved','denied','withdrawn','leased')),
  details jsonb NOT NULL,
  move_in_on date,
  monthly_income_minor bigint CHECK (monthly_income_minor IS NULL OR monthly_income_minor >= 0),
  disclosures jsonb NOT NULL DEFAULT '[]',
  screening_consent_text text,
  screening_consent_at timestamptz,
  ip text,
  fee_minor bigint NOT NULL DEFAULT 0,
  fee_status text NOT NULL DEFAULT 'none' CHECK (fee_status IN ('none','due','paid','waived')),
  screening_provider text,
  screening_status text CHECK (screening_status IN ('requested','complete','failed')),
  screening_ref text,
  screening_result jsonb,
  decision_reason text CHECK (length(decision_reason) <= 2000),
  decided_by text,
  decided_at timestamptz,
  adverse_action_sent_at timestamptz,
  lease_id uuid,
  status_token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, listing_id) REFERENCES property.listings (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.customers (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.applications'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.applications'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.applications FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.applications TO rental_app;
--> statement-breakpoint
-- What the applicant agreed to (disclosures, consent) is never rewritten.
GRANT UPDATE (status, fee_status, screening_provider, screening_status, screening_ref, screening_result, decision_reason, decided_by, decided_at,
  adverse_action_sent_at, lease_id, updated_at) ON property.applications TO rental_app;
--> statement-breakpoint
CREATE TRIGGER application_no_delete BEFORE DELETE ON property.applications FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- Signing: a document sent to the tenant, signed through the provider (or recorded as signed on paper).
CREATE TABLE property.esign_requests (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  lease_id uuid NOT NULL,
  party_id uuid NOT NULL,
  document_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('test','paper')),
  status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','signed','void')),
  token_hash text UNIQUE,
  token_expires timestamptz,
  document_sha256 text NOT NULL,
  disclosures jsonb NOT NULL DEFAULT '[]',
  signer_name text,
  signer_ip text,
  signed_at timestamptz,
  certificate_document_id uuid,
  note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES property.leases (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.esign_requests'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.esign_requests'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_read('property.esign_requests'::regclass, 'property.tenant_has_lease(lease_id)');
--> statement-breakpoint
REVOKE ALL ON property.esign_requests FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.esign_requests TO rental_app;
--> statement-breakpoint
GRANT UPDATE (status, disclosures, signer_name, signer_ip, signed_at, certificate_document_id, note) ON property.esign_requests TO rental_app;
--> statement-breakpoint
CREATE TRIGGER esign_no_delete BEFORE DELETE ON property.esign_requests FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
CREATE FUNCTION property.esign_for_token(p_hash text) RETURNS TABLE (tenant_id uuid, request_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT e.tenant_id, e.id FROM property.esign_requests e WHERE e.token_hash = p_hash AND e.token_expires > now() AND e.status IN ('sent','signed')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.esign_for_token(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.esign_for_token(text) TO rental_app;
--> statement-breakpoint
CREATE FUNCTION property.application_for_token(p_hash text) RETURNS TABLE (tenant_id uuid, application_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.tenant_id, a.id FROM property.applications a WHERE a.status_token_hash = p_hash
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.application_for_token(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.application_for_token(text) TO rental_app;
--> statement-breakpoint
CREATE TABLE property.move_in_checklists (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  lease_id uuid NOT NULL,
  items jsonb NOT NULL,
  completed_at timestamptz,
  completed_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, lease_id),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES property.leases (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.move_in_checklists'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.move_in_checklists'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.move_in_checklists FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.move_in_checklists TO rental_app;

-- Reports and 1099s: a tax profile per payee (owner or vendor) with the full TIN sealed and only the
-- last 4 readable, and a record of each 1099 marked as filed. Additive: two new tables.
CREATE TABLE property.tax_profiles (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  party_id uuid NOT NULL,
  legal_name text NOT NULL CHECK (length(legal_name) BETWEEN 1 AND 200),
  tin_type text NOT NULL CHECK (tin_type IN ('ssn','ein')),
  tin_last4 text NOT NULL CHECK (tin_last4 ~ '^\d{4}$'),
  tin_enc text NOT NULL,
  w9_received_on date,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, party_id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.customers (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.tax_profiles'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.tax_profiles'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.tax_profiles FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.tax_profiles TO rental_app;
--> statement-breakpoint
CREATE TABLE property.tax_filings (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tax_year int NOT NULL CHECK (tax_year BETWEEN 2020 AND 2100),
  form text NOT NULL CHECK (form IN ('1099-NEC','1099-MISC')),
  party_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  filed_ref text CHECK (length(filed_ref) <= 100),
  filed_by text NOT NULL,
  filed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, tax_year, form, party_id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.customers (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.tax_filings'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.tax_filings'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.tax_filings FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.tax_filings TO rental_app;
--> statement-breakpoint
CREATE TRIGGER tax_filing_immutable BEFORE UPDATE OR DELETE ON property.tax_filings FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();

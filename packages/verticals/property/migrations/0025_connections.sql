-- Optional outside services, one per kind: online payments, tenant screening, 1099 e-filing.
-- Doing it yourself (record payments, enter screening results, upload the 1099 file) always works;
-- a connection only adds automation. Keys are sealed with the app key before they reach this table.
CREATE TABLE property.connections (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('payments','screening','tax_filing')),
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 60),
  mode text NOT NULL DEFAULT 'sandbox' CHECK (mode IN ('sandbox','live')),
  credentials_enc text NOT NULL,
  -- Shown to staff so they can tell which key is saved (last 4 characters), never the key itself.
  hint text,
  status text NOT NULL DEFAULT 'saved' CHECK (status IN ('saved','connected','error')),
  last_error text,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, kind)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.connections'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.connections'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.connections FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON property.connections TO rental_app;

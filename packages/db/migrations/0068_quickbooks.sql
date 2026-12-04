-- QuickBooks Online: each workspace may connect one QuickBooks company (Intuit's own sign-in). Rent Hatch sends
-- customers, invoices (booked orders), payments and refunds there, once each; the links remember what became what.
CREATE TABLE accounting_connections (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  provider text NOT NULL DEFAULT 'quickbooks',
  environment text NOT NULL DEFAULT 'sandbox',
  realm_id text NOT NULL,
  company_name text,
  access_token_enc text NOT NULL,
  access_expires_at timestamptz NOT NULL,
  refresh_token_enc text NOT NULL,
  refresh_expires_at timestamptz,
  status text NOT NULL DEFAULT 'active',
  -- Owner's choices: accounts, tax handling, sync start date.
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  connected_at timestamptz NOT NULL DEFAULT now(),
  last_sync_at timestamptz,
  last_error text,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT accounting_connections_provider CHECK (provider IN ('quickbooks')),
  CONSTRAINT accounting_connections_env CHECK (environment IN ('sandbox','production')),
  CONSTRAINT accounting_connections_status CHECK (status IN ('active','needs_attention','disconnected'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX accounting_connections_one ON accounting_connections (tenant_id, provider);
--> statement-breakpoint
SELECT app_enable_tenant_rls('accounting_connections'::regclass);
--> statement-breakpoint
CREATE TABLE accounting_links (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  provider text NOT NULL DEFAULT 'quickbooks',
  entity text NOT NULL,
  local_id text NOT NULL,
  remote_id text NOT NULL,
  sync_token text,
  -- What was last sent (total, status), so an unchanged record is not sent again.
  fingerprint text,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT accounting_links_entity CHECK (entity IN ('customer','item','invoice','payment','refund','account'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX accounting_links_once ON accounting_links (tenant_id, provider, entity, local_id);
--> statement-breakpoint
SELECT app_enable_tenant_rls('accounting_links'::regclass);
--> statement-breakpoint
CREATE TABLE accounting_sync_log (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  provider text NOT NULL DEFAULT 'quickbooks',
  entity text NOT NULL,
  local_id text,
  label text,
  action text NOT NULL,
  ok boolean NOT NULL,
  message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT accounting_sync_log_message CHECK (message IS NULL OR length(message) <= 2000)
);
--> statement-breakpoint
CREATE INDEX accounting_sync_log_recent ON accounting_sync_log (tenant_id, created_at DESC);
--> statement-breakpoint
SELECT app_enable_tenant_rls('accounting_sync_log'::regclass);
--> statement-breakpoint
-- FreedomFun's manual workflow, kept: a "QuickBooks Payment" (paid through a QuickBooks invoice).
ALTER TABLE payments DROP CONSTRAINT payments_method;
--> statement-breakpoint
ALTER TABLE payments ADD CONSTRAINT payments_method CHECK (method IN ('cash','check','zelle','venmo','cash_app','ach','card','link','gift_card','quickbooks','other'));

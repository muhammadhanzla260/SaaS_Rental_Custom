-- Bank feeds: a workspace connects its bank through a data provider (Plaid) and transactions flow in.
-- The provider's access token is kept encrypted by the app (never readable in the database). Feed lines
-- are a copy of what the bank reports; they feed the deposit check and the month-end statement import,
-- where every existing check still applies. Additive.
CREATE TABLE platform.bank_feeds (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('plaid')),
  item_id text NOT NULL,
  institution_name text,
  access_token_sealed text NOT NULL,
  cursor text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','login_required','error','removed')),
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 500),
  last_synced_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (provider, item_id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.bank_feeds'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('platform.bank_feeds'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON platform.bank_feeds TO rental_app;
--> statement-breakpoint
CREATE TABLE platform.bank_feed_accounts (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  feed_id uuid NOT NULL,
  provider_account_id text NOT NULL,
  name text NOT NULL,
  mask text,
  type text,
  subtype text,
  -- Which of the workspace's own bank accounts this is (trust or operating); null = not used.
  bank_account_id uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, feed_id, provider_account_id),
  FOREIGN KEY (tenant_id, feed_id) REFERENCES platform.bank_feeds (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES platform.bank_accounts (tenant_id, id)
);
--> statement-breakpoint
-- One feed account per bank account, so a bank line is never counted twice.
CREATE UNIQUE INDEX bank_feed_accounts_one_per_bank ON platform.bank_feed_accounts (tenant_id, bank_account_id) WHERE bank_account_id IS NOT NULL;
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.bank_feed_accounts'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('platform.bank_feed_accounts'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON platform.bank_feed_accounts TO rental_app;
--> statement-breakpoint
CREATE TABLE platform.bank_feed_lines (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  feed_account_id uuid NOT NULL,
  provider_line_id text NOT NULL,
  posted_on date NOT NULL,
  -- Money in is positive, money out negative (the opposite of Plaid's sign).
  amount_minor bigint NOT NULL,
  description text CHECK (description IS NULL OR length(description) <= 300),
  pending boolean NOT NULL DEFAULT false,
  removed_at timestamptz,
  -- A payment this deposit was matched to by the deposit check.
  receipt_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, feed_account_id, provider_line_id),
  FOREIGN KEY (tenant_id, feed_account_id) REFERENCES platform.bank_feed_accounts (tenant_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX bank_feed_lines_posted ON platform.bank_feed_lines (tenant_id, feed_account_id, posted_on) WHERE removed_at IS NULL;
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.bank_feed_lines'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('platform.bank_feed_lines'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON platform.bank_feed_lines TO rental_app;

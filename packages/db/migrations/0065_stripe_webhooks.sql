-- Payment plan, release 2: Stripe tells Rent Hatch about payments, refunds and disputes as they happen.
-- Owner-pasted keys: each card account gets its own private webhook address (a random token) and the signing
-- secret Stripe shows for it. Connect: the platform endpoint finds the account by its Stripe account id.
ALTER TABLE payment_accounts ADD COLUMN connection_mode text NOT NULL DEFAULT 'keys';
--> statement-breakpoint
ALTER TABLE payment_accounts ADD CONSTRAINT payment_accounts_connection CHECK (connection_mode IN ('keys','connect'));
--> statement-breakpoint
ALTER TABLE payment_accounts ADD COLUMN stripe_account_id text;
--> statement-breakpoint
ALTER TABLE payment_accounts ADD COLUMN webhook_token text;
--> statement-breakpoint
ALTER TABLE payment_accounts ADD COLUMN webhook_secret_enc text;
--> statement-breakpoint
ALTER TABLE payment_accounts ADD COLUMN last_event_at timestamptz;
--> statement-breakpoint
ALTER TABLE payment_accounts ADD COLUMN status text NOT NULL DEFAULT 'active';
--> statement-breakpoint
ALTER TABLE payment_accounts ADD CONSTRAINT payment_accounts_status CHECK (status IN ('active','needs_attention','disconnected'));
--> statement-breakpoint
CREATE UNIQUE INDEX payment_accounts_webhook_token ON payment_accounts (webhook_token) WHERE webhook_token IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX payment_accounts_stripe_account ON payment_accounts (stripe_account_id) WHERE stripe_account_id IS NOT NULL;
--> statement-breakpoint
UPDATE payment_accounts SET webhook_token = replace(gen_random_uuid()::text, '-', '') WHERE provider = 'stripe' AND webhook_token IS NULL;
--> statement-breakpoint
-- Webhooks arrive without a workspace: these find exactly one account, and nothing else.
CREATE OR REPLACE FUNCTION app_stripe_account_by_token(p_token text) RETURNS TABLE (tenant_id uuid, account_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT tenant_id, id FROM payment_accounts WHERE webhook_token = p_token AND provider = 'stripe' AND length(p_token) >= 24 LIMIT 1;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_stripe_account_by_acct(p_acct text) RETURNS TABLE (tenant_id uuid, account_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT tenant_id, id FROM payment_accounts WHERE stripe_account_id = p_acct AND connection_mode = 'connect' AND p_acct LIKE 'acct\_%' LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_stripe_account_by_token(text), app_stripe_account_by_acct(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_stripe_account_by_token(text), app_stripe_account_by_acct(text) TO rental_app;

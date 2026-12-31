-- A private payment link for money asked of an owner (no login, like a customer's booking link), the repair
-- reserve marked as such, and returning it when the home was not rented. Additive.
ALTER TABLE property.owner_contributions ADD COLUMN is_reserve boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE property.owner_contributions ADD COLUMN pay_token_hash text;
--> statement-breakpoint
ALTER TABLE property.owner_contributions ADD COLUMN pay_token_sealed text;
--> statement-breakpoint
ALTER TABLE property.owner_contributions ADD COLUMN return_requested_at timestamptz;
--> statement-breakpoint
ALTER TABLE property.owner_contributions ADD COLUMN return_requested_by text;
--> statement-breakpoint
UPDATE property.owner_contributions SET is_reserve = true WHERE reason ILIKE 'repair reserve%';
--> statement-breakpoint
CREATE UNIQUE INDEX owner_contributions_pay_token ON property.owner_contributions (pay_token_hash) WHERE pay_token_hash IS NOT NULL;
--> statement-breakpoint
-- Finds the workspace and the request from the secret in the link, nothing else.
CREATE FUNCTION property.owner_request_for_token(p_hash text) RETURNS TABLE (tenant_id uuid, contribution_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT o.tenant_id, o.id FROM property.owner_contributions o WHERE o.pay_token_hash = p_hash
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.owner_request_for_token(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.owner_request_for_token(text) TO rental_app;
--> statement-breakpoint
-- Returning a reserve sets it to zero from today; the change guard still protects past terms.
GRANT UPDATE (reserve_target_minor) ON property.management_agreements TO rental_app;

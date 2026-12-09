-- QA DR-20: the vendor can accept or decline a job and send an estimate from the job link; staff can see
-- the link again (kept encrypted with the app key, readable only by the server).
ALTER TABLE property.work_orders
  ADD COLUMN job_token_sealed text,
  ADD COLUMN vendor_response text CHECK (vendor_response IN ('accepted','declined')),
  ADD COLUMN vendor_responded_at timestamptz,
  ADD COLUMN vendor_decline_reason text CHECK (vendor_decline_reason IS NULL OR length(vendor_decline_reason) <= 500),
  ADD COLUMN vendor_estimate_minor bigint CHECK (vendor_estimate_minor IS NULL OR vendor_estimate_minor BETWEEN 1 AND 100000000),
  ADD COLUMN vendor_estimate_note text CHECK (vendor_estimate_note IS NULL OR length(vendor_estimate_note) <= 1000);
--> statement-breakpoint
-- QA DR-13: a tenant or owner who signs in with no staff workspace lands on their portal, not on sign-up.
CREATE FUNCTION property.portals_of(p_user text)
RETURNS TABLE (slug text, kind text, business text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT ON (t.slug, a.kind) t.slug, a.kind, t.name
  FROM property.portal_access a
  JOIN public.tenants t ON t.id = a.tenant_id AND t.status <> 'closed'
  WHERE a.user_id = p_user AND a.revoked_at IS NULL AND a.accepted_at IS NOT NULL
  ORDER BY t.slug, a.kind
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.portals_of(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.portals_of(text) TO rental_app;
--> statement-breakpoint
-- A vendor who turned a job down can still open the link and see that they did (the job is back to
-- 'open'); the server refuses any further change from them.
DROP FUNCTION property.job_for_token(text);
--> statement-breakpoint
CREATE FUNCTION property.job_for_token(p_hash text) RETURNS TABLE (tenant_id uuid, work_order_id uuid, declined boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT w.tenant_id, w.id, coalesce(w.vendor_response = 'declined', false) FROM property.work_orders w
  WHERE w.job_token_hash = p_hash AND w.job_token_expires > now()
    AND (w.status IN ('assigned','scheduled','completed') OR (w.status = 'open' AND w.vendor_response = 'declined'))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.job_for_token(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.job_for_token(text) TO rental_app;

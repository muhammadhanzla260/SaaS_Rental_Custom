-- Tenant portal (PM6-01 first slice). Same rules as the owner portal: separate from memberships,
-- read only, and only the tenant's own lease.
ALTER TABLE property.portal_access ADD COLUMN kind text NOT NULL DEFAULT 'owner' CHECK (kind IN ('owner','tenant'));
--> statement-breakpoint
GRANT INSERT ON property.portal_access TO rental_app;
--> statement-breakpoint
DROP FUNCTION property.portal_invite(text);
--> statement-breakpoint
CREATE FUNCTION property.portal_invite(p_hash text)
RETURNS TABLE (email text, party_name text, business text, slug text, state text, kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.email, c.display_name, t.name, t.slug::text,
    CASE WHEN a.revoked_at IS NOT NULL OR t.status = 'closed' THEN 'invalid' WHEN a.accepted_at IS NOT NULL THEN 'used'
         WHEN a.expires_at < now() THEN 'expired' ELSE 'open' END, a.kind
  FROM property.portal_access a
  JOIN public.tenants t ON t.id = a.tenant_id
  JOIN public.customers c ON c.tenant_id = a.tenant_id AND c.id = a.party_id
  WHERE a.token_hash = p_hash
$$;
--> statement-breakpoint
DROP FUNCTION property.portal_for(text, text);
--> statement-breakpoint
CREATE FUNCTION property.portal_for(p_user text, p_slug text, p_kind text)
RETURNS TABLE (tenant_id uuid, party_id uuid, party_name text, business text, timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.tenant_id, a.party_id, c.display_name, t.name, t.timezone
  FROM property.portal_access a
  JOIN public.tenants t ON t.id = a.tenant_id AND t.slug = p_slug AND t.status <> 'closed'
  JOIN public.customers c ON c.tenant_id = a.tenant_id AND c.id = a.party_id
  WHERE a.user_id = p_user AND a.kind = p_kind AND a.revoked_at IS NULL
  ORDER BY a.accepted_at DESC LIMIT 1
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.portal_invite(text), property.portal_for(text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.portal_invite(text), property.portal_for(text, text, text) TO rental_app;
--> statement-breakpoint
CREATE FUNCTION public.app_portal_tenant() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN current_setting('app.portal_kind', true) = 'tenant' THEN nullif(current_setting('app.party_id', true), '')::uuid END
$$;
--> statement-breakpoint
CREATE FUNCTION property.tenant_has_lease(p_lease uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM property.leases WHERE tenant_id = app_current_tenant() AND id = p_lease AND tenant_party_id = app_portal_tenant())
$$;
--> statement-breakpoint
CREATE FUNCTION property.tenant_has_property(p_property uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM property.leases WHERE tenant_id = app_current_tenant() AND property_id = p_property
    AND tenant_party_id = app_portal_tenant() AND status = 'active')
$$;
--> statement-breakpoint
ALTER POLICY portal_read ON property.properties USING (public.app_portal_is_staff() OR property.owner_has_property(id) OR property.tenant_has_property(id));
--> statement-breakpoint
ALTER POLICY portal_read ON platform.ledger_balances USING (public.app_portal_is_staff()
  OR dim_key LIKE 'p:' || public.app_portal_owner()::text || '|%' OR dim_key LIKE 'p:' || public.app_portal_tenant()::text || '|%');
--> statement-breakpoint
ALTER POLICY portal_read ON platform.ledger_accounts USING (public.app_portal_is_staff()
  OR (code = '2000' AND public.app_portal_owner() IS NOT NULL) OR (code = '2100' AND public.app_portal_tenant() IS NOT NULL));
--> statement-breakpoint
SELECT app_enable_portal_read('property.leases'::regclass, 'tenant_party_id = public.app_portal_tenant()');
--> statement-breakpoint
SELECT app_enable_portal_read('property.charges'::regclass, 'property.tenant_has_lease(lease_id)');
--> statement-breakpoint
SELECT app_enable_portal_read('property.receipts'::regclass, 'property.tenant_has_lease(lease_id)');
--> statement-breakpoint
SELECT app_enable_portal_read('property.allocations'::regclass,
  'EXISTS (SELECT 1 FROM property.charges c WHERE c.tenant_id = allocations.tenant_id AND c.id = allocations.charge_id)');

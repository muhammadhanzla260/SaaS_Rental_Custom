-- Owner portal (PM0-02 second half, PM6-02 first slice). Owner logins are kept apart from memberships,
-- so an owner is never a member of the workspace and the staff app cannot see them. An owner session
-- may only read, and only rows about that owner.
CREATE TABLE property.portal_access (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  party_id uuid NOT NULL,
  email text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  user_id text,
  accepted_at timestamptz,
  revoked_at timestamptz,
  invited_by text NOT NULL,
  invited_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.customers (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.portal_access'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.portal_access'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.portal_access FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.portal_access TO rental_app;
--> statement-breakpoint
GRANT UPDATE (revoked_at) ON property.portal_access TO rental_app;
--> statement-breakpoint
-- The three look-ups below happen before a workspace is known, so they run as the owner.
CREATE FUNCTION property.portal_invite(p_hash text)
RETURNS TABLE (email text, party_name text, business text, slug text, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.email, c.display_name, t.name, t.slug::text,
    CASE WHEN a.revoked_at IS NOT NULL OR t.status = 'closed' THEN 'invalid' WHEN a.accepted_at IS NOT NULL THEN 'used'
         WHEN a.expires_at < now() THEN 'expired' ELSE 'open' END
  FROM property.portal_access a
  JOIN public.tenants t ON t.id = a.tenant_id
  JOIN public.customers c ON c.tenant_id = a.tenant_id AND c.id = a.party_id
  WHERE a.token_hash = p_hash
$$;
--> statement-breakpoint
CREATE FUNCTION property.portal_accept(p_hash text, p_user text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a property.portal_access; v_slug text;
BEGIN
  SELECT * INTO a FROM property.portal_access WHERE token_hash = p_hash FOR UPDATE;
  IF NOT FOUND OR a.revoked_at IS NOT NULL OR a.accepted_at IS NOT NULL OR a.expires_at < now() THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user AND lower(u.email::text) = lower(a.email)) THEN RETURN NULL; END IF;
  UPDATE property.portal_access SET user_id = p_user, accepted_at = now() WHERE tenant_id = a.tenant_id AND id = a.id;
  SELECT slug::text INTO v_slug FROM public.tenants WHERE id = a.tenant_id;
  RETURN v_slug;
END $$;
--> statement-breakpoint
CREATE FUNCTION property.portal_for(p_user text, p_slug text)
RETURNS TABLE (tenant_id uuid, party_id uuid, party_name text, business text, timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.tenant_id, a.party_id, c.display_name, t.name, t.timezone
  FROM property.portal_access a
  JOIN public.tenants t ON t.id = a.tenant_id AND t.slug = p_slug AND t.status <> 'closed'
  JOIN public.customers c ON c.tenant_id = a.tenant_id AND c.id = a.party_id
  WHERE a.user_id = p_user AND a.revoked_at IS NULL
  ORDER BY a.accepted_at DESC LIMIT 1
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.portal_invite(text), property.portal_accept(text, text), property.portal_for(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.portal_invite(text), property.portal_accept(text, text), property.portal_for(text, text) TO rental_app;
--> statement-breakpoint
CREATE FUNCTION public.app_portal_owner() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN current_setting('app.portal_kind', true) = 'owner' THEN nullif(current_setting('app.party_id', true), '')::uuid END
$$;
--> statement-breakpoint
CREATE FUNCTION property.owner_has_property(p_property uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM property.ownership_sets o JOIN property.ownership_shares s ON s.tenant_id = o.tenant_id AND s.ownership_set_id = o.id
    WHERE o.tenant_id = app_current_tenant() AND o.property_id = p_property AND s.owner_party_id = app_portal_owner() AND o.effective @> current_date)
$$;
--> statement-breakpoint
CREATE FUNCTION property.owner_has_batch(p_batch uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM property.payout_items i WHERE i.tenant_id = app_current_tenant() AND i.batch_id = p_batch AND i.owner_party_id = app_portal_owner())
$$;
--> statement-breakpoint
-- Replaces the blanket refusal with "may read these rows"; writing stays staff only.
CREATE FUNCTION public.app_enable_portal_read(tbl regclass, rule text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('DROP POLICY IF EXISTS portal_staff_only ON %s', tbl);
  EXECUTE format('CREATE POLICY portal_read ON %s AS RESTRICTIVE FOR SELECT USING (public.app_portal_is_staff() OR (%s))', tbl, rule);
  EXECUTE format('CREATE POLICY portal_no_insert ON %s AS RESTRICTIVE FOR INSERT WITH CHECK (public.app_portal_is_staff())', tbl);
  EXECUTE format('CREATE POLICY portal_no_update ON %s AS RESTRICTIVE FOR UPDATE USING (public.app_portal_is_staff())', tbl);
  EXECUTE format('CREATE POLICY portal_no_delete ON %s AS RESTRICTIVE FOR DELETE USING (public.app_portal_is_staff())', tbl);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.app_enable_portal_read(regclass, text) FROM PUBLIC;
--> statement-breakpoint
SELECT app_enable_portal_read('property.properties'::regclass, 'property.owner_has_property(id)');
--> statement-breakpoint
SELECT app_enable_portal_read('property.management_agreements'::regclass, 'property.owner_has_property(property_id)');
--> statement-breakpoint
SELECT app_enable_portal_read('property.owner_statements'::regclass, 'owner_party_id = public.app_portal_owner()');
--> statement-breakpoint
SELECT app_enable_portal_read('property.payout_items'::regclass, 'owner_party_id = public.app_portal_owner()');
--> statement-breakpoint
SELECT app_enable_portal_read('property.payout_batches'::regclass, 'property.owner_has_batch(id)');
--> statement-breakpoint
SELECT app_enable_portal_read('platform.ledger_balances'::regclass, $r$dim_key LIKE 'p:' || public.app_portal_owner()::text || '|%'$r$);
--> statement-breakpoint
SELECT app_enable_portal_read('platform.fund_holds'::regclass, $r$dim_key LIKE 'p:' || public.app_portal_owner()::text || '|%'$r$);
--> statement-breakpoint
SELECT app_enable_portal_read('platform.ledger_accounts'::regclass, $r$code = '2000' AND public.app_portal_owner() IS NOT NULL$r$);

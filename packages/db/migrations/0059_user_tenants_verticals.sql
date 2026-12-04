-- DR-15: the workspace picker shows whether each workspace rents cars or events.
DROP FUNCTION IF EXISTS app_user_tenants(text);
--> statement-breakpoint
CREATE FUNCTION app_user_tenants(p_user_id text)
RETURNS TABLE (tenant_id uuid, slug text, name text, role text, brand_color text, logo_file_id uuid, status text, onboarded boolean, locations integer, verticals text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.slug::text, t.name, m.role, t.brand_color, t.logo_file_id, t.status, t.onboarded_at IS NOT NULL,
         (SELECT count(*)::int FROM locations l WHERE l.tenant_id = t.id AND l.is_active),
         t.verticals
  FROM memberships m JOIN tenants t ON t.id = m.tenant_id
  WHERE m.user_id = p_user_id AND m.status = 'active' AND t.status <> 'closed'
  ORDER BY t.name
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_tenants(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_tenants(text) TO rental_app;

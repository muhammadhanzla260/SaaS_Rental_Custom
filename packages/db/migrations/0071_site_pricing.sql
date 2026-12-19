-- Public pricing for the marketing site, edited by the platform owner in the console (Plans & pricing).
-- One row (id = 1) holds the whole config as JSON; every save is kept in site_pricing_history.
-- No tenant data and no table privileges for the app role: reads and writes go through the functions below.
-- Anyone may read the published config (it is on the public website); only a platform admin may change it.
CREATE TABLE site_pricing (
  id smallint PRIMARY KEY DEFAULT 1,
  config jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL,
  CONSTRAINT site_pricing_single CHECK (id = 1)
);
--> statement-breakpoint
CREATE TABLE site_pricing_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at timestamptz NOT NULL DEFAULT now(),
  admin_user_id text NOT NULL,
  config jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE site_pricing ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE site_pricing_history ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON site_pricing, site_pricing_history FROM rental_app;
--> statement-breakpoint
CREATE INDEX site_pricing_history_at ON site_pricing_history (at DESC);
--> statement-breakpoint
-- The published config with its save time, or null when nothing was ever saved (the site uses its defaults).
CREATE OR REPLACE FUNCTION app_site_pricing() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT config || jsonb_build_object('updatedAt', to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
  FROM site_pricing WHERE id = 1
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_platform_set_site_pricing(p_admin text, p_config jsonb) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_at timestamptz := now();
BEGIN
  PERFORM app_assert_platform_admin(p_admin);
  IF jsonb_typeof(p_config) <> 'object' OR pg_column_size(p_config) > 65536 THEN
    RAISE EXCEPTION 'invalid pricing config' USING ERRCODE = '22023';
  END IF;
  INSERT INTO site_pricing (id, config, updated_at, updated_by) VALUES (1, p_config - 'updatedAt', v_at, p_admin)
  ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by;
  INSERT INTO site_pricing_history (at, admin_user_id, config) VALUES (v_at, p_admin, p_config - 'updatedAt');
  RETURN v_at;
END $$;
--> statement-breakpoint
-- Recent saves, newest first, with who made them (for the console's history list and undo).
CREATE OR REPLACE FUNCTION app_platform_site_pricing_history(p_admin text, p_limit integer)
RETURNS TABLE (at timestamptz, admin_user_id text, admin_name text, config jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM app_assert_platform_admin(p_admin);
  RETURN QUERY
  SELECT h.at, h.admin_user_id, u.name, h.config
  FROM site_pricing_history h LEFT JOIN users u ON u.id = h.admin_user_id
  ORDER BY h.at DESC LIMIT LEAST(GREATEST(p_limit, 1), 50);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_site_pricing(), app_platform_set_site_pricing(text, jsonb), app_platform_site_pricing_history(text, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_site_pricing(), app_platform_set_site_pricing(text, jsonb), app_platform_site_pricing_history(text, integer) TO rental_app;

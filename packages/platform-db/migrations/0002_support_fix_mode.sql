-- Support sessions get a mode. 'view' (the default, as before) is read-only. 'fix' lets the platform admin work in
-- the workspace like a workspace Admin, so they can do technical setup for a client. Every change in a fix session
-- is written to the audit log as platform support, and the session start records the mode and the reason.
-- Expand only: the 4-argument start function and app_active_impersonation stay for the code already deployed.

ALTER TABLE platform_impersonations ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'view';
--> statement-breakpoint
ALTER TABLE platform_impersonations DROP CONSTRAINT IF EXISTS platform_impersonations_mode;
--> statement-breakpoint
ALTER TABLE platform_impersonations ADD CONSTRAINT platform_impersonations_mode CHECK (mode IN ('view', 'fix'));
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_platform_start_support(p_admin text, p_tenant uuid, p_session_sha256 text, p_reason text, p_mode text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  PERFORM app_assert_platform_admin(p_admin);
  IF p_mode NOT IN ('view', 'fix') THEN RAISE EXCEPTION 'support mode must be view or fix'; END IF;
  UPDATE platform_impersonations SET ended_at = now()
  WHERE admin_user_id = p_admin AND session_token_sha256 = p_session_sha256 AND ended_at IS NULL;
  INSERT INTO platform_impersonations (admin_user_id, tenant_id, session_token_sha256, reason, mode)
  VALUES (p_admin, p_tenant, p_session_sha256, p_reason, p_mode) RETURNING id INTO v_id;
  INSERT INTO audit_log (tenant_id, actor_type, actor_user_id, entity_type, entity_id, action, changes)
  VALUES (p_tenant, 'platform', p_admin, 'tenant', p_tenant,
          CASE WHEN p_mode = 'fix' THEN 'platform.fix_session_started' ELSE 'platform.impersonation_started' END,
          jsonb_build_object('reason', p_reason, 'mode', p_mode));
  RETURN v_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_platform_start_support(text, uuid, text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_platform_start_support(text, uuid, text, text, text) TO rental_app;
--> statement-breakpoint

-- The active support session for this admin + login session + workspace (12 hours max), with its mode.
CREATE OR REPLACE FUNCTION app_active_support(p_user text, p_session_sha256 text, p_tenant uuid)
RETURNS TABLE (id uuid, reason text, started_at timestamptz, mode text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.id, i.reason, i.started_at, i.mode FROM platform_impersonations i
  WHERE i.admin_user_id = p_user AND i.session_token_sha256 = p_session_sha256 AND i.tenant_id = p_tenant
    AND i.ended_at IS NULL AND i.started_at > now() - interval '12 hours'
    AND app_is_platform_admin(p_user)
  ORDER BY i.started_at DESC LIMIT 1
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_active_support(text, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_active_support(text, text, uuid) TO rental_app;

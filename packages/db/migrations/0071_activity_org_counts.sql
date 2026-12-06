-- Console > Activity organization list: count what the workspace timeline shows. Before, it counted only events
-- tagged with the workspace, so a member's sign-ins and two-step verification (account pages, no workspace yet)
-- and data changes were left out: three failed sign-ins and three rejected codes still showed as "Smooth".
-- Now: workspace events + its members' events that belong to no workspace + data changes (audit_log).
CREATE OR REPLACE FUNCTION app_platform_activity_orgs(p_admin text, p_since timestamptz DEFAULT NULL)
RETURNS TABLE (tenant_id uuid, events bigint, issues bigint, errors bigint, people bigint, last_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_since timestamptz := coalesce(p_since, now() - interval '7 days');
BEGIN
  PERFORM app_assert_platform_admin(p_admin);
  RETURN QUERY
  WITH ev AS (
    SELECT e.tenant_id AS tid, e.at, e.outcome, e.user_id
    FROM activity_events e
    WHERE e.tenant_id IS NOT NULL AND e.at >= v_since
    UNION ALL
    SELECT m.tenant_id, e.at, e.outcome, e.user_id
    FROM activity_events e
    JOIN memberships m ON m.user_id = e.user_id
    WHERE e.tenant_id IS NULL AND e.user_id IS NOT NULL AND e.at >= v_since
    UNION ALL
    SELECT a.tenant_id, a.at, 'ok'::text, a.actor_user_id
    FROM audit_log a
    WHERE a.tenant_id IS NOT NULL AND a.at >= v_since
  )
  SELECT ev.tid, count(*), count(*) FILTER (WHERE ev.outcome IN ('fail', 'error')), count(*) FILTER (WHERE ev.outcome = 'error'),
         count(DISTINCT ev.user_id), max(ev.at)
  FROM ev
  GROUP BY ev.tid;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_platform_activity_orgs(text, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_platform_activity_orgs(text, timestamptz) TO rental_app;

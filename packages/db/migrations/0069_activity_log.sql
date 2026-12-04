-- Platform activity log: what every person in every workspace did, saw and ran into (platform console).
-- Pages opened, clicks, every server action with its outcome, messages shown on screen, sign-ins, and
-- errors. It complements audit_log (data changes) and messages (email/SMS delivery); the console reads
-- all three together. No tenant policy: the app role cannot read or write the table directly. Rows are
-- written through app_log_activity and read only by the platform owner through the functions below.
-- Kept 180 days (pruned a little at a time by the insert function, so it needs no worker).
CREATE TABLE activity_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at timestamptz NOT NULL DEFAULT now(),
  tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,
  user_id text,
  session_key text,
  kind text NOT NULL,
  name text NOT NULL,
  outcome text NOT NULL DEFAULT 'info',
  message text,
  path text,
  duration_ms integer,
  request_id text,
  reference text,
  ip inet,
  user_agent text,
  meta jsonb,
  CONSTRAINT activity_events_kind CHECK (kind IN ('page', 'click', 'action', 'auth', 'error', 'client_error', 'ui', 'system')),
  CONSTRAINT activity_events_outcome CHECK (outcome IN ('ok', 'fail', 'error', 'info'))
);
--> statement-breakpoint
ALTER TABLE activity_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Defence in depth: no table privileges at all for the app role (default privileges would grant them).
REVOKE ALL ON activity_events FROM rental_app;
--> statement-breakpoint
CREATE INDEX activity_events_tenant_at ON activity_events (tenant_id, at DESC);
--> statement-breakpoint
CREATE INDEX activity_events_user_at ON activity_events (user_id, at DESC);
--> statement-breakpoint
CREATE INDEX activity_events_issues ON activity_events (tenant_id, at DESC) WHERE outcome IN ('fail', 'error');
--> statement-breakpoint
CREATE INDEX activity_events_at ON activity_events (at);
--> statement-breakpoint
-- Write a batch (at most 100 rows). The server fills in who and where after checking the session and
-- membership; text is trimmed here so nothing oversized lands. Unknown workspaces are dropped.
CREATE OR REPLACE FUNCTION app_log_activity(p_events jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  IF p_events IS NULL OR jsonb_typeof(p_events) <> 'array' THEN RETURN 0; END IF;
  INSERT INTO activity_events (at, tenant_id, user_id, session_key, kind, name, outcome, message, path, duration_ms, request_id, reference, ip, user_agent, meta)
  SELECT
    least(greatest(coalesce(e.at, now()), now() - interval '1 day'), now()),
    e.tenant_id,
    left(e.user_id, 100),
    left(e.session_key, 64),
    e.kind,
    left(coalesce(nullif(e.name, ''), e.kind), 200),
    coalesce(e.outcome, 'info'),
    left(e.message, 1000),
    left(e.path, 500),
    CASE WHEN e.duration_ms IS NULL THEN NULL ELSE least(greatest(e.duration_ms, 0), 86400000) END,
    left(e.request_id, 64),
    left(e.reference, 64),
    e.ip,
    left(e.user_agent, 300),
    CASE WHEN e.meta IS NULL OR octet_length(e.meta::text) > 8000 THEN NULL ELSE e.meta END
  FROM (SELECT * FROM jsonb_to_recordset(p_events) AS x(
          at timestamptz, tenant_id uuid, user_id text, session_key text, kind text, name text, outcome text, message text, path text,
          duration_ms integer, request_id text, reference text, ip inet, user_agent text, meta jsonb)
        LIMIT 100) e
  WHERE e.kind IN ('page', 'click', 'action', 'auth', 'error', 'client_error', 'ui', 'system')
    AND (e.outcome IS NULL OR e.outcome IN ('ok', 'fail', 'error', 'info'))
    AND (e.tenant_id IS NULL OR EXISTS (SELECT 1 FROM tenants t WHERE t.id = e.tenant_id));
  GET DIAGNOSTICS n = ROW_COUNT;
  -- Retention: about one call in 200 removes a slice of rows past 180 days.
  IF random() < 0.005 THEN
    DELETE FROM activity_events WHERE id IN (SELECT id FROM activity_events WHERE at < now() - interval '180 days' LIMIT 5000);
  END IF;
  RETURN n;
END $$;
--> statement-breakpoint
-- Members of a workspace (for sign-in events, which belong to a person rather than a workspace).
CREATE OR REPLACE FUNCTION app_activity_member_ids(p_tenant uuid) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.user_id FROM memberships m WHERE m.tenant_id = p_tenant;
$$;
--> statement-breakpoint
-- One timeline for a workspace: activity events, data changes (audit_log) and email/SMS delivery
-- (messages), newest first. Filters: one person, kinds, problems only, time window, text search,
-- and a cursor (p_before) for older pages. Customer addresses are never returned.
CREATE OR REPLACE FUNCTION app_platform_activity(
  p_admin text, p_tenant uuid, p_user text DEFAULT NULL, p_kinds text[] DEFAULT NULL, p_issues_only boolean DEFAULT false,
  p_since timestamptz DEFAULT NULL, p_before timestamptz DEFAULT NULL, p_q text DEFAULT NULL, p_limit integer DEFAULT 200)
RETURNS TABLE (id uuid, at timestamptz, source text, kind text, name text, outcome text, message text, path text, duration_ms integer,
               user_id text, user_name text, user_email text, request_id text, reference text, ip text, user_agent text, meta jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_since timestamptz := coalesce(p_since, now() - interval '7 days');
  v_before timestamptz := coalesce(p_before, now() + interval '1 minute');
  v_q text := nullif(trim(coalesce(p_q, '')), '');
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 1000);
BEGIN
  PERFORM app_assert_platform_admin(p_admin);
  RETURN QUERY
  WITH members AS (SELECT app_activity_member_ids(p_tenant) AS uid),
  ev AS (
    SELECT e.id, e.at, 'activity'::text AS source, e.kind, e.name, e.outcome, e.message, e.path, e.duration_ms, e.user_id,
           e.request_id, e.reference, host(e.ip) AS ip, e.user_agent, e.meta
    FROM activity_events e
    WHERE (e.tenant_id = p_tenant OR (e.tenant_id IS NULL AND e.user_id IN (SELECT uid FROM members)))
      AND e.at >= v_since AND e.at < v_before
      AND (p_user IS NULL OR e.user_id = p_user)
      AND (p_kinds IS NULL OR e.kind = ANY (p_kinds))
      AND (NOT p_issues_only OR e.outcome IN ('fail', 'error'))
    ORDER BY e.at DESC
    LIMIT v_limit
  ),
  ch AS (
    SELECT a.id, a.at, 'audit'::text, 'change'::text, a.action, 'ok'::text, NULL::text, NULL::text, NULL::integer,
           a.actor_user_id, NULL::text, NULL::text, host(a.ip), NULL::text,
           jsonb_build_object('entity', a.entity_type, 'entityId', a.entity_id, 'actor', a.actor_type, 'changes', a.changes)
    FROM audit_log a
    WHERE a.tenant_id = p_tenant AND a.at >= v_since AND a.at < v_before
      AND NOT p_issues_only
      AND (p_user IS NULL OR a.actor_user_id = p_user)
      AND (p_kinds IS NULL OR 'change' = ANY (p_kinds))
    ORDER BY a.at DESC
    LIMIT v_limit
  ),
  ms AS (
    SELECT m.id, coalesce(m.sent_at, m.updated_at, m.created_at) AS at, 'messages'::text, 'message'::text,
           (m.channel || ' ' || m.type), CASE m.status WHEN 'sent' THEN 'ok' WHEN 'failed' THEN 'fail' ELSE 'info' END,
           CASE WHEN m.last_error IS NOT NULL THEN m.status || ': ' || m.last_error ELSE m.status END,
           NULL::text, NULL::integer, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text,
           jsonb_build_object('channel', m.channel, 'type', m.type, 'status', m.status, 'audience', m.audience, 'attempts', m.attempts,
                              'scheduledFor', m.scheduled_for, 'orderId', m.order_id, 'subject', m.subject)
    FROM messages m
    WHERE m.tenant_id = p_tenant AND coalesce(m.sent_at, m.updated_at, m.created_at) >= v_since
      AND coalesce(m.sent_at, m.updated_at, m.created_at) < v_before
      AND p_user IS NULL
      AND (p_kinds IS NULL OR 'message' = ANY (p_kinds))
      AND (NOT p_issues_only OR m.status = 'failed')
    ORDER BY 2 DESC
    LIMIT v_limit
  ),
  allrows AS (SELECT * FROM ev UNION ALL SELECT * FROM ch UNION ALL SELECT * FROM ms)
  SELECT r.id, r.at, r.source, r.kind, r.name, r.outcome, r.message, r.path, r.duration_ms, r.user_id,
         u.name::text, u.email::text, r.request_id, r.reference, r.ip, r.user_agent, r.meta
  FROM allrows r
  LEFT JOIN users u ON u.id = r.user_id
  WHERE v_q IS NULL OR r.name ILIKE '%' || v_q || '%' OR r.message ILIKE '%' || v_q || '%' OR r.path ILIKE '%' || v_q || '%'
     OR u.name ILIKE '%' || v_q || '%' OR u.email::text ILIKE '%' || v_q || '%' OR r.reference = v_q OR r.request_id = v_q
  ORDER BY r.at DESC
  LIMIT v_limit;
END $$;
--> statement-breakpoint
-- People in a workspace with their activity in the window (members with none are listed too).
CREATE OR REPLACE FUNCTION app_platform_activity_people(p_admin text, p_tenant uuid, p_since timestamptz DEFAULT NULL)
RETURNS TABLE (user_id text, name text, email text, role text, member boolean, last_seen timestamptz, events bigint, pages bigint,
               actions_ok bigint, actions_failed bigint, errors bigint, sessions bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_since timestamptz := coalesce(p_since, now() - interval '7 days');
BEGIN
  PERFORM app_assert_platform_admin(p_admin);
  RETURN QUERY
  WITH stats AS (
    SELECT e.user_id AS uid, max(e.at) AS last_seen, count(*) AS events,
           count(*) FILTER (WHERE e.kind = 'page') AS pages,
           count(*) FILTER (WHERE e.kind = 'action' AND e.outcome = 'ok') AS actions_ok,
           count(*) FILTER (WHERE e.kind = 'action' AND e.outcome IN ('fail', 'error')) AS actions_failed,
           count(*) FILTER (WHERE e.outcome = 'error') AS errors,
           count(DISTINCT e.session_key) AS sessions
    FROM activity_events e
    WHERE e.user_id IS NOT NULL AND e.at >= v_since
      AND (e.tenant_id = p_tenant OR (e.tenant_id IS NULL AND e.user_id IN (SELECT app_activity_member_ids(p_tenant))))
    GROUP BY e.user_id
  ),
  people AS (
    SELECT m.user_id AS uid, m.role, true AS member FROM memberships m WHERE m.tenant_id = p_tenant
    UNION ALL
    SELECT s.uid, NULL::text, false FROM stats s WHERE NOT EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = p_tenant AND m.user_id = s.uid)
  )
  SELECT p.uid, u.name::text, u.email::text, p.role, p.member, s.last_seen, coalesce(s.events, 0), coalesce(s.pages, 0),
         coalesce(s.actions_ok, 0), coalesce(s.actions_failed, 0), coalesce(s.errors, 0), coalesce(s.sessions, 0)
  FROM people p
  LEFT JOIN users u ON u.id = p.uid
  LEFT JOIN stats s ON s.uid = p.uid
  ORDER BY s.last_seen DESC NULLS LAST, u.name;
END $$;
--> statement-breakpoint
-- Problems in a workspace, grouped: the same failure seen many times is one line with a count.
CREATE OR REPLACE FUNCTION app_platform_activity_issues(p_admin text, p_tenant uuid, p_since timestamptz DEFAULT NULL, p_user text DEFAULT NULL)
RETURNS TABLE (kind text, name text, message text, outcome text, hits bigint, people bigint, first_at timestamptz, last_at timestamptz, last_reference text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_since timestamptz := coalesce(p_since, now() - interval '7 days');
BEGIN
  PERFORM app_assert_platform_admin(p_admin);
  RETURN QUERY
  SELECT e.kind, e.name, left(regexp_replace(coalesce(e.message, ''), 'Reference: \S+', 'Reference: ...'), 300) AS msg, max(e.outcome),
         count(*), count(DISTINCT e.user_id), min(e.at), max(e.at), (array_agg(e.reference ORDER BY e.at DESC) FILTER (WHERE e.reference IS NOT NULL))[1]
  FROM activity_events e
  WHERE e.outcome IN ('fail', 'error') AND e.at >= v_since
    AND (p_user IS NULL OR e.user_id = p_user)
    AND (e.tenant_id = p_tenant OR (e.tenant_id IS NULL AND e.user_id IN (SELECT app_activity_member_ids(p_tenant))))
  GROUP BY e.kind, e.name, msg
  ORDER BY max(e.at) DESC
  LIMIT 50;
END $$;
--> statement-breakpoint
-- Every workspace with its activity in the window (the console's organization picker).
CREATE OR REPLACE FUNCTION app_platform_activity_orgs(p_admin text, p_since timestamptz DEFAULT NULL)
RETURNS TABLE (tenant_id uuid, events bigint, issues bigint, errors bigint, people bigint, last_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_since timestamptz := coalesce(p_since, now() - interval '7 days');
BEGIN
  PERFORM app_assert_platform_admin(p_admin);
  RETURN QUERY
  SELECT e.tenant_id, count(*), count(*) FILTER (WHERE e.outcome IN ('fail', 'error')), count(*) FILTER (WHERE e.outcome = 'error'),
         count(DISTINCT e.user_id), max(e.at)
  FROM activity_events e
  WHERE e.tenant_id IS NOT NULL AND e.at >= v_since
  GROUP BY e.tenant_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_log_activity(jsonb), app_activity_member_ids(uuid),
  app_platform_activity(text, uuid, text, text[], boolean, timestamptz, timestamptz, text, integer),
  app_platform_activity_people(text, uuid, timestamptz), app_platform_activity_issues(text, uuid, timestamptz, text),
  app_platform_activity_orgs(text, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_log_activity(jsonb),
  app_platform_activity(text, uuid, text, text[], boolean, timestamptz, timestamptz, text, integer),
  app_platform_activity_people(text, uuid, timestamptz), app_platform_activity_issues(text, uuid, timestamptz, text),
  app_platform_activity_orgs(text, timestamptz) TO rental_app;

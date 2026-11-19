-- QA AC-02, AC-03, JG-05: shared, durable throttle for sign-in, sign-up and code emails.
-- One row per key (e.g. login:<email>, signup:<ip>). Fixed window; past the limit the key is
-- blocked for p_block seconds. The app role cannot read the table, only call the functions.
CREATE TABLE auth_throttle (
  key text PRIMARY KEY,
  hits integer NOT NULL DEFAULT 0,
  window_start timestamptz NOT NULL DEFAULT now(),
  blocked_until timestamptz,
  CONSTRAINT auth_throttle_key_len CHECK (length(key) <= 300)
);
--> statement-breakpoint
ALTER TABLE auth_throttle ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE INDEX auth_throttle_window ON auth_throttle (window_start);
--> statement-breakpoint
-- Count one hit. Returns 0 when allowed, else the seconds to wait.
CREATE OR REPLACE FUNCTION app_throttle_hit(p_key text, p_limit integer, p_window integer, p_block integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r auth_throttle%ROWTYPE;
BEGIN
  INSERT INTO auth_throttle AS t (key, hits, window_start) VALUES (left(p_key, 300), 1, now())
  ON CONFLICT (key) DO UPDATE SET
    hits = CASE WHEN t.window_start < now() - make_interval(secs => p_window) THEN 1 ELSE t.hits + 1 END,
    window_start = CASE WHEN t.window_start < now() - make_interval(secs => p_window) THEN now() ELSE t.window_start END
  RETURNING * INTO r;
  IF r.blocked_until IS NOT NULL AND r.blocked_until > now() THEN
    RETURN greatest(1, ceil(extract(epoch FROM r.blocked_until - now()))::integer);
  END IF;
  IF r.hits > p_limit THEN
    UPDATE auth_throttle SET blocked_until = now() + make_interval(secs => p_block) WHERE key = r.key;
    RETURN p_block;
  END IF;
  RETURN 0;
END $$;
--> statement-breakpoint
-- A successful sign-in clears the account's failures.
CREATE OR REPLACE FUNCTION app_throttle_clear(p_key text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM auth_throttle WHERE key = left(p_key, 300);
$$;
--> statement-breakpoint
-- Housekeeping (worker): rows idle for a day.
CREATE OR REPLACE FUNCTION app_throttle_prune() RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH d AS (DELETE FROM auth_throttle WHERE window_start < now() - interval '1 day' AND (blocked_until IS NULL OR blocked_until < now()) RETURNING 1)
  SELECT count(*)::integer FROM d;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_throttle_hit(text, integer, integer, integer), app_throttle_clear(text), app_throttle_prune() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_throttle_hit(text, integer, integer, integer), app_throttle_clear(text), app_throttle_prune() TO rental_app;

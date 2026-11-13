-- C0 platform foundations (car rental plan, section 14 / C0).
-- 1. Database limits for the app role: a slow or stuck statement is killed, never queued forever.
-- 2. Currency stored on every money row (amounts stay in the currency's minor unit).
-- 3. Shared order header: vertical, payer kind and bill-to, plus a (tenant_id, id, vertical) key that
--    per-vertical detail tables will reference (the database stops a car booking attaching to an event order).
-- 4. Transactional outbox: domain events written in the same transaction as the change.
-- 5. One job per workspace: a schedule table replaces loops over every workspace.
-- 6. Approvals inbox, shared by human rule approvals and agent actions.
-- 7. Settings and rules stored as versioned data with draft and publish.

-- 1 ------------------------------------------------------------------------------------------------
ALTER ROLE rental_app SET statement_timeout = '15s';
--> statement-breakpoint
ALTER ROLE rental_app SET lock_timeout = '5s';
--> statement-breakpoint
ALTER ROLE rental_app SET idle_in_transaction_session_timeout = '30s';
--> statement-breakpoint

-- 2 ------------------------------------------------------------------------------------------------
-- Filled from the workspace's currency when an insert leaves it out (old code paths keep working).
CREATE OR REPLACE FUNCTION app_fill_currency() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency IS NULL THEN
    SELECT t.currency INTO NEW.currency FROM tenants t WHERE t.id = NEW.tenant_id;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['orders','order_lines','payments','refunds','invoices','credits','credit_applications','products','product_location_prices'] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS currency text', tbl);
    EXECUTE format('UPDATE %I x SET currency = t.currency FROM tenants t WHERE t.id = x.tenant_id AND x.currency IS NULL', tbl);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN currency SET NOT NULL', tbl);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (currency ~ ''^[A-Z]{3}$'')', tbl, tbl || '_currency_iso');
    EXECUTE format('DROP TRIGGER IF EXISTS fill_currency ON %I', tbl);
    EXECUTE format('CREATE TRIGGER fill_currency BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION app_fill_currency()', tbl);
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE tenants ADD CONSTRAINT tenants_currency_iso CHECK (currency ~ '^[A-Z]{3}$');
--> statement-breakpoint

-- 3 ------------------------------------------------------------------------------------------------
ALTER TABLE orders ADD COLUMN vertical text NOT NULL DEFAULT 'events';
--> statement-breakpoint
ALTER TABLE orders ADD CONSTRAINT orders_vertical CHECK (vertical IN ('events','cars'));
--> statement-breakpoint
ALTER TABLE orders ADD COLUMN payer_kind text NOT NULL DEFAULT 'customer';
--> statement-breakpoint
ALTER TABLE orders ADD CONSTRAINT orders_payer_kind CHECK (payer_kind IN ('customer','company','broker','insurer'));
--> statement-breakpoint
ALTER TABLE orders ADD COLUMN bill_to_customer_id uuid;
--> statement-breakpoint
ALTER TABLE orders ADD CONSTRAINT orders_bill_to_fk FOREIGN KEY (tenant_id, bill_to_customer_id) REFERENCES customers (tenant_id, id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE orders ADD CONSTRAINT orders_tenant_id_id_vertical UNIQUE (tenant_id, id, vertical);
--> statement-breakpoint
-- A header never changes vertical once created (its detail rows live in that vertical's tables).
CREATE OR REPLACE FUNCTION app_orders_vertical_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.vertical IS DISTINCT FROM OLD.vertical THEN
    RAISE EXCEPTION 'An order''s vertical cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER orders_vertical_immutable BEFORE UPDATE OF vertical ON orders FOR EACH ROW EXECUTE FUNCTION app_orders_vertical_immutable();
--> statement-breakpoint

-- 4 ------------------------------------------------------------------------------------------------
CREATE TABLE outbox_events (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  name text NOT NULL,
  key text NOT NULL,
  payload jsonb NOT NULL,
  actor jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT outbox_events_name CHECK (name ~ '^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)*\.[A-Z][A-Za-z0-9]*\.v[1-9][0-9]*$'),
  CONSTRAINT outbox_events_payload_size CHECK (pg_column_size(payload) <= 65536)
);
--> statement-breakpoint
CREATE INDEX outbox_events_pending ON outbox_events (next_attempt_at, seq) WHERE published_at IS NULL;
--> statement-breakpoint
CREATE INDEX outbox_events_key ON outbox_events (tenant_id, key, seq);
--> statement-breakpoint
SELECT app_enable_tenant_rls('outbox_events'::regclass);
--> statement-breakpoint
-- Events are facts: the app may add them, never rewrite or delete them. Publishing is done by the
-- worker (owner role).
REVOKE UPDATE, DELETE ON outbox_events FROM rental_app;
--> statement-breakpoint
-- Which subscriber has handled which event, so a handler runs at most once per event.
CREATE TABLE outbox_deliveries (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  subscriber text NOT NULL,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, event_id, subscriber),
  FOREIGN KEY (tenant_id, event_id) REFERENCES outbox_events (tenant_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('outbox_deliveries'::regclass);
--> statement-breakpoint

-- 5 ------------------------------------------------------------------------------------------------
CREATE TABLE workspace_jobs (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  job text NOT NULL,
  every_seconds integer NOT NULL CHECK (every_seconds >= 60),
  next_run_at timestamptz NOT NULL DEFAULT now(),
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_error text,
  failures integer NOT NULL DEFAULT 0,
  paused boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, job),
  CONSTRAINT workspace_jobs_job CHECK (job ~ '^[a-z][a-z0-9_]{1,60}$')
);
--> statement-breakpoint
CREATE INDEX workspace_jobs_due ON workspace_jobs (next_run_at) WHERE NOT paused;
--> statement-breakpoint
SELECT app_enable_tenant_rls('workspace_jobs'::regclass);
--> statement-breakpoint

-- 6 ------------------------------------------------------------------------------------------------
CREATE TABLE approvals (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  number text NOT NULL,
  kind text NOT NULL,
  subject_type text NOT NULL,
  subject_id text NOT NULL,
  location_id uuid,
  title text NOT NULL,
  reason text NOT NULL,
  -- The exact command to run if approved (contract name + payload), shown as a diff before deciding.
  command jsonb,
  diff jsonb,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  requested_by jsonb NOT NULL,
  required_role text,
  status text NOT NULL DEFAULT 'pending',
  decided_by_user_id text,
  decided_at timestamptz,
  decision_note text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT approvals_status CHECK (status IN ('pending','approved','rejected','expired','cancelled')),
  CONSTRAINT approvals_kind CHECK (kind IN ('rule','agent_action','override','setting_publish','rule_publish')),
  CONSTRAINT approvals_decided CHECK (
    (status = 'pending' AND decided_at IS NULL)
    OR (status IN ('approved','rejected') AND decided_at IS NOT NULL AND decided_by_user_id IS NOT NULL)
    OR status IN ('expired','cancelled')
  ),
  CONSTRAINT approvals_location_fk FOREIGN KEY (tenant_id, location_id) REFERENCES locations (tenant_id, id) ON DELETE SET NULL (location_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX approvals_number ON approvals (tenant_id, number);
--> statement-breakpoint
CREATE INDEX approvals_pending ON approvals (tenant_id, created_at DESC) WHERE status = 'pending';
--> statement-breakpoint
-- One open request per subject and kind: asking twice returns the same request.
CREATE UNIQUE INDEX approvals_one_open ON approvals (tenant_id, kind, subject_type, subject_id) WHERE status = 'pending';
--> statement-breakpoint
SELECT app_enable_tenant_rls('approvals'::regclass);
--> statement-breakpoint

-- 7 ------------------------------------------------------------------------------------------------
-- Every change is a new row; published values are never edited, only superseded.
CREATE TABLE setting_values (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  key text NOT NULL,
  level text NOT NULL,
  -- The branch / class / vehicle / booking the value belongs to; '' for the workspace level.
  ref_id text NOT NULL DEFAULT '',
  value jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  effective_from timestamptz NOT NULL DEFAULT now(),
  reason text,
  set_by_user_id text,
  published_by_user_id text,
  published_at timestamptz,
  superseded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT setting_values_key CHECK (key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  CONSTRAINT setting_values_level CHECK (level IN ('workspace','branch','vehicle_class','vehicle_model','vehicle','channel','rate_plan','corporate','booking')),
  CONSTRAINT setting_values_status CHECK (status IN ('draft','published','discarded')),
  CONSTRAINT setting_values_booking_reason CHECK (level <> 'booking' OR (reason IS NOT NULL AND length(trim(reason)) > 0))
);
--> statement-breakpoint
-- At most one live published value and one open draft per key and place (same effective date).
CREATE UNIQUE INDEX setting_values_live ON setting_values (tenant_id, key, level, ref_id, effective_from) WHERE status = 'published' AND superseded_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX setting_values_draft ON setting_values (tenant_id, key, level, ref_id) WHERE status = 'draft';
--> statement-breakpoint
SELECT app_enable_tenant_rls('setting_values'::regclass);
--> statement-breakpoint
CREATE TABLE rule_versions (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  rule_id text NOT NULL,
  version integer NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  definition jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  effective_from timestamptz NOT NULL DEFAULT now(),
  created_by_user_id text,
  published_by_user_id text,
  published_at timestamptz,
  superseded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT rule_versions_status CHECK (status IN ('draft','published','archived','discarded')),
  CONSTRAINT rule_versions_size CHECK (pg_column_size(definition) <= 32768)
);
--> statement-breakpoint
CREATE UNIQUE INDEX rule_versions_version ON rule_versions (tenant_id, rule_id, version);
--> statement-breakpoint
CREATE UNIQUE INDEX rule_versions_live ON rule_versions (tenant_id, rule_id) WHERE status = 'published' AND superseded_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX rule_versions_draft ON rule_versions (tenant_id, rule_id) WHERE status = 'draft';
--> statement-breakpoint
SELECT app_enable_tenant_rls('rule_versions'::regclass);

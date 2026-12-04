-- Payment plan, release 1: the owner chooses which ways customers can pay, and a customer who picks a
-- manual way (Zelle, cash, pay the driver...) leaves a promise the office sees until the money arrives.
CREATE TABLE payment_options (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  location_id uuid,
  kind text NOT NULL,
  label text NOT NULL,
  instructions text,
  enabled boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  min_cents bigint,
  max_cents bigint,
  applies_to text NOT NULL DEFAULT 'both',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES locations (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT payment_options_kind CHECK (kind IN ('cash','check','zelle','venmo','cash_app','ach','pay_driver','other')),
  CONSTRAINT payment_options_applies CHECK (applies_to IN ('both','deposit','balance')),
  CONSTRAINT payment_options_label CHECK (length(label) BETWEEN 1 AND 40),
  CONSTRAINT payment_options_instructions CHECK (instructions IS NULL OR length(instructions) <= 600),
  CONSTRAINT payment_options_limits CHECK ((min_cents IS NULL OR min_cents >= 0) AND (max_cents IS NULL OR max_cents >= coalesce(min_cents, 0)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX payment_options_kind_scope ON payment_options (tenant_id, kind, coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid));
--> statement-breakpoint
SELECT app_enable_tenant_rls('payment_options'::regclass);
--> statement-breakpoint
CREATE TABLE payment_promises (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  kind text NOT NULL,
  label text NOT NULL,
  plan text NOT NULL,
  amount_cents bigint NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  payment_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT payment_promises_plan CHECK (plan IN ('deposit','full','balance')),
  CONSTRAINT payment_promises_status CHECK (status IN ('pending','received','replaced','cancelled')),
  CONSTRAINT payment_promises_amount CHECK (amount_cents > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX payment_promises_one_open ON payment_promises (tenant_id, order_id) WHERE status = 'pending';
--> statement-breakpoint
SELECT app_enable_tenant_rls('payment_promises'::regclass);
--> statement-breakpoint
-- A promise belongs to a booking, so it follows the car/event split like the other booking rows (QA JG-06).
CREATE POLICY payment_promises_order_scope ON payment_promises AS RESTRICTIVE FOR ALL TO rental_app
  USING (app_order_visible(order_id)) WITH CHECK (app_order_visible(order_id));
--> statement-breakpoint
-- Cash App joins the ways staff can record money.
ALTER TABLE payments DROP CONSTRAINT payments_method;
--> statement-breakpoint
ALTER TABLE payments ADD CONSTRAINT payments_method CHECK (method IN ('cash','check','zelle','venmo','cash_app','ach','card','link','other'));

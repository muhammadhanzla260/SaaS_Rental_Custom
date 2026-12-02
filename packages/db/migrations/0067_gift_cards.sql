-- Payment plan, release 4: gift cards. The owner issues a card with a code and a balance; redeeming it records a
-- "Gift card" payment on an order and lowers the balance in the same transaction, so a balance is never spent twice.
CREATE TABLE gift_cards (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  code text NOT NULL,
  initial_cents bigint NOT NULL,
  balance_cents bigint NOT NULL,
  recipient_name text,
  recipient_email text,
  note text,
  paid_by text NOT NULL DEFAULT 'cash',
  valid_until date,
  voided_at timestamptz,
  created_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT gift_cards_code UNIQUE (tenant_id, code),
  CONSTRAINT gift_cards_amounts CHECK (initial_cents > 0 AND balance_cents >= 0 AND balance_cents <= initial_cents),
  CONSTRAINT gift_cards_paid_by CHECK (paid_by IN ('cash','card','check','zelle','venmo','cash_app','ach','free')),
  CONSTRAINT gift_cards_code_format CHECK (code ~ '^GC-[A-Z0-9]{4}-[A-Z0-9]{4}$')
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('gift_cards'::regclass);
--> statement-breakpoint
CREATE TABLE gift_card_redemptions (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  gift_card_id uuid NOT NULL,
  order_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  amount_cents bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, gift_card_id) REFERENCES gift_cards (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT gift_card_redemptions_amount CHECK (amount_cents > 0)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('gift_card_redemptions'::regclass);
--> statement-breakpoint
CREATE POLICY gift_card_redemptions_order_scope ON gift_card_redemptions AS RESTRICTIVE FOR ALL TO rental_app
  USING (app_order_visible(order_id)) WITH CHECK (app_order_visible(order_id));
--> statement-breakpoint
ALTER TABLE payments DROP CONSTRAINT payments_method;
--> statement-breakpoint
ALTER TABLE payments ADD CONSTRAINT payments_method CHECK (method IN ('cash','check','zelle','venmo','cash_app','ach','card','link','gift_card','other'));

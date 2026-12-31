-- The repair flow from the tenant's photo to the proof it is fixed.
-- Additive: which photos prove the finished work, when the expected cost was last set (only approvals asked
-- since then count), when the office checked the request, and a key that stops a resent request twice.
ALTER TABLE property.documents ADD COLUMN proof boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE property.work_orders ADD COLUMN cost_set_at timestamptz, ADD COLUMN assessed_at timestamptz, ADD COLUMN request_key uuid;
--> statement-breakpoint
CREATE UNIQUE INDEX work_orders_request_key ON property.work_orders (tenant_id, request_key) WHERE request_key IS NOT NULL;

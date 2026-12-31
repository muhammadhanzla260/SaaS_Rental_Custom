-- After PR 27 QA. Additive only.
-- 1. When a public pay page last asked Stripe about a payment: at most once every 30 seconds (QA QM-27-04 / AC-03),
--    so reloading a link cannot run up calls against the business's Stripe account.
-- 2. Two indexes for the Clients and Owner leads pages (QA AC-01: 16 s at 500 owners, under a second with these).
ALTER TABLE property.owner_payments ADD COLUMN synced_at timestamptz;
--> statement-breakpoint
ALTER TABLE property.application_payments ADD COLUMN synced_at timestamptz;
--> statement-breakpoint
GRANT UPDATE (synced_at) ON property.owner_payments TO rental_app;
--> statement-breakpoint
GRANT UPDATE (synced_at) ON property.application_payments TO rental_app;
--> statement-breakpoint
CREATE INDEX owner_contributions_owner_requested ON property.owner_contributions (tenant_id, owner_party_id) WHERE status = 'requested';
--> statement-breakpoint
CREATE INDEX leases_property ON property.leases (tenant_id, property_id);

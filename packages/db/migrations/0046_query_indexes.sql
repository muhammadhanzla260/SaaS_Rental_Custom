-- Indexes for the filters Alexa found scanning whole tables (QA C-07). Safe to run twice.
CREATE INDEX IF NOT EXISTS "orders_booked_at_idx" ON "orders" USING btree ("tenant_id","booked_at") WHERE "orders"."status" in ('booked','completed');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "reservations_location_until_idx" ON "reservations" USING btree ("tenant_id","location_id","blocked_until");--> statement-breakpoint
-- Activity feed: newest first per workspace (audit_log is partitioned and kept out of drizzle; the index applies to every partition).
CREATE INDEX IF NOT EXISTS "audit_log_tenant_at" ON "audit_log" USING btree ("tenant_id","at" DESC);

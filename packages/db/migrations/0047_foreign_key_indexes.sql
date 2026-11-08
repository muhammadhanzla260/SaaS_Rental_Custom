-- An index behind every foreign key (QA C-09): deleting a parent row (closing a workspace, removing a
-- location or product, an order's reservations) no longer scans the whole child table per row.
-- Alexa measured 523 s to purge a workspace with 20k orders. Safe to run twice.
CREATE INDEX IF NOT EXISTS reservations_order_idx ON reservations (tenant_id, order_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS reservations_order_line_idx ON reservations (tenant_id, order_line_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS credit_applications_order_idx ON credit_applications (tenant_id, order_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS order_lines_product_idx ON order_lines (tenant_id, product_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS orders_location_idx ON orders (tenant_id, location_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS inventory_pools_location_idx ON inventory_pools (tenant_id, location_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS inventory_units_location_idx ON inventory_units (tenant_id, location_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS product_location_prices_location_idx ON product_location_prices (tenant_id, location_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS membership_locations_location_idx ON membership_locations (tenant_id, location_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS tax_rates_location_idx ON tax_rates (tenant_id, location_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS coach_photos_file_idx ON coach_photos (tenant_id, file_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS maintenance_tickets_product_idx ON maintenance_tickets (tenant_id, product_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS maintenance_tickets_location_idx ON maintenance_tickets (tenant_id, location_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS maintenance_tickets_unit_idx ON maintenance_tickets (tenant_id, unit_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS platform_impersonations_tenant_idx ON platform_impersonations (tenant_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS order_staff_user_id_idx ON order_staff (user_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS invitations_invited_by_idx ON invitations (invited_by_user_id);

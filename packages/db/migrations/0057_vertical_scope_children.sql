-- QA JG-06: the car/event split (0047) covered only the orders header. Rows that belong to a booking
-- now follow it: visible only when the booking is visible in this transaction's scope. The orders
-- policies (tenant, vertical, branch) apply inside app_order_visible, so the branch limit carries over too.
-- Refunds follow their payment. Driver ID documents (keyed by customer, no booking) are cars-scope only.
CREATE OR REPLACE FUNCTION app_order_visible(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM orders o WHERE o.id = p_order);
$$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_order_visible(uuid) TO rental_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_cars_in_scope() RETURNS boolean
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT 'cars' = ANY (app_current_verticals());
$$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_cars_in_scope() TO rental_app;
--> statement-breakpoint
CREATE POLICY issued_documents_order_scope ON issued_documents AS RESTRICTIVE FOR ALL TO rental_app
  USING (app_order_visible(order_id)) WITH CHECK (app_order_visible(order_id));
--> statement-breakpoint
CREATE POLICY ledger_entries_order_scope ON ledger_entries AS RESTRICTIVE FOR ALL TO rental_app
  USING (app_order_visible(order_id)) WITH CHECK (app_order_visible(order_id));
--> statement-breakpoint
CREATE POLICY gateway_payments_order_scope ON gateway_payments AS RESTRICTIVE FOR ALL TO rental_app
  USING (app_order_visible(order_id)) WITH CHECK (app_order_visible(order_id));
--> statement-breakpoint
CREATE POLICY agreements_order_scope ON cars.agreements AS RESTRICTIVE FOR ALL TO rental_app
  USING (app_order_visible(reservation_id)) WITH CHECK (app_order_visible(reservation_id));
--> statement-breakpoint
CREATE POLICY holds_order_scope ON cars.holds AS RESTRICTIVE FOR ALL TO rental_app
  USING (app_order_visible(reservation_id)) WITH CHECK (app_order_visible(reservation_id));
--> statement-breakpoint
CREATE POLICY inspections_order_scope ON cars.inspections AS RESTRICTIVE FOR ALL TO rental_app
  USING (app_order_visible(reservation_id)) WITH CHECK (app_order_visible(reservation_id));
--> statement-breakpoint
CREATE POLICY reservation_drivers_order_scope ON cars.reservation_drivers AS RESTRICTIVE FOR ALL TO rental_app
  USING (app_order_visible(reservation_id)) WITH CHECK (app_order_visible(reservation_id));
--> statement-breakpoint
CREATE POLICY reservations_order_scope ON cars.reservations AS RESTRICTIVE FOR ALL TO rental_app
  USING (app_order_visible(id)) WITH CHECK (app_order_visible(id));
--> statement-breakpoint
CREATE POLICY driver_documents_cars_scope ON cars.driver_documents AS RESTRICTIVE FOR ALL TO rental_app
  USING (app_cars_in_scope()) WITH CHECK (app_cars_in_scope());
--> statement-breakpoint
CREATE POLICY gateway_refunds_order_scope ON gateway_refunds AS RESTRICTIVE FOR ALL TO rental_app
  USING (EXISTS (SELECT 1 FROM gateway_payments gp WHERE gp.id = gateway_refunds.payment_id))
  WITH CHECK (EXISTS (SELECT 1 FROM gateway_payments gp WHERE gp.id = gateway_refunds.payment_id));

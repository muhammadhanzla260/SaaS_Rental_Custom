-- QA JG-09: event reports must not list (or export the contact details and marketing flags of)
-- customers who only ever rented a car. Event reports run in the events scope, which cannot see car
-- orders, so this definer function answers for the current workspace only (app_current_tenant()).
CREATE OR REPLACE FUNCTION app_car_only_customers() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id FROM customers c
  WHERE c.tenant_id = app_current_tenant()
    AND EXISTS (SELECT 1 FROM orders o WHERE o.tenant_id = c.tenant_id AND o.customer_id = c.id AND o.vertical = 'cars')
    AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.tenant_id = c.tenant_id AND o.customer_id = c.id AND o.vertical = 'events')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_car_only_customers() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_car_only_customers() TO rental_app;

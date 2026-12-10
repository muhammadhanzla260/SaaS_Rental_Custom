-- A workspace may run property management. Widening a check on a small table; safe on the live database.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE public.tenants DROP CONSTRAINT tenants_verticals;
--> statement-breakpoint
ALTER TABLE public.tenants ADD CONSTRAINT tenants_verticals CHECK (verticals <@ ARRAY['events','cars','property']::text[] AND cardinality(verticals) >= 1);

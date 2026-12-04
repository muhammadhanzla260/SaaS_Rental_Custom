-- C2: shared order header spike + car reservations, drivers and holds.
--
-- 1. Vertical scope on the shared header. A transaction sees only event orders unless it says
--    otherwise (SET LOCAL app.verticals = 'cars' | 'events,cars' | 'all'). Every existing event query
--    stays correct with no code change; car code opts in. RESTRICTIVE, so it narrows tenant isolation.
CREATE OR REPLACE FUNCTION app_current_verticals() RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN coalesce(current_setting('app.verticals', true), '') = '' THEN ARRAY['events']
    WHEN current_setting('app.verticals', true) = 'all' THEN ARRAY['events','cars']
    ELSE string_to_array(current_setting('app.verticals', true), ',')
  END
$$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_current_verticals() TO rental_app;
--> statement-breakpoint
CREATE POLICY orders_vertical_scope ON orders AS RESTRICTIVE FOR ALL TO rental_app
  USING (vertical = ANY (app_current_verticals()))
  WITH CHECK (vertical = ANY (app_current_verticals()));
--> statement-breakpoint

-- 2. Reservations: the cars vertical's detail row for a header. The FK on (tenant_id, id, vertical)
--    with vertical fixed to 'cars' means a reservation can only ever attach to a cars header.
CREATE TABLE cars.reservations (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL,
  vertical text NOT NULL DEFAULT 'cars' CHECK (vertical = 'cars'),
  status text NOT NULL DEFAULT 'draft',
  class_id uuid NOT NULL,
  model_id uuid,
  vehicle_id uuid,
  booked_as text NOT NULL DEFAULT 'class',
  service_mode text NOT NULL DEFAULT 'self_drive',
  pickup_location_id uuid NOT NULL,
  return_location_id uuid NOT NULL,
  pickup_at timestamptz NOT NULL,
  return_at timestamptz NOT NULL,
  pickup_kind text NOT NULL DEFAULT 'branch',
  channel text NOT NULL DEFAULT 'counter',
  flight_number text,
  hold_expires_at timestamptz,
  quote jsonb,
  policy_snapshot jsonb,
  snapshot_hash text,
  risk_score integer,
  risk_decision text,
  decision text,
  approval_id uuid,
  confirmed_at timestamptz,
  ready_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, id, vertical) REFERENCES orders (tenant_id, id, vertical) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, class_id) REFERENCES cars.vehicle_classes (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, model_id) REFERENCES cars.vehicle_models (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES cars.vehicles (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, pickup_location_id) REFERENCES locations (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, return_location_id) REFERENCES locations (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT reservations_status CHECK (status IN ('draft','held','pending_approval','confirmed','ready','on_rent','closed','expired','declined','cancelled','no_show')),
  CONSTRAINT reservations_booked_as CHECK (booked_as IN ('class','model','vehicle')),
  CONSTRAINT reservations_specific CHECK (booked_as <> 'vehicle' OR vehicle_id IS NOT NULL),
  CONSTRAINT reservations_model CHECK (booked_as <> 'model' OR model_id IS NOT NULL),
  CONSTRAINT reservations_mode CHECK (service_mode IN ('self_drive','chauffeur','transfer','insurance_replacement')),
  CONSTRAINT reservations_pickup_kind CHECK (pickup_kind IN ('branch','delivery','airport')),
  CONSTRAINT reservations_window CHECK (return_at > pickup_at),
  CONSTRAINT reservations_risk CHECK (risk_decision IS NULL OR risk_decision IN ('allow','review','deposit_up','pay_now','deny'))
);
--> statement-breakpoint
CREATE INDEX reservations_window_idx ON cars.reservations (tenant_id, pickup_at, return_at);
--> statement-breakpoint
CREATE INDEX reservations_status_idx ON cars.reservations (tenant_id, status);
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.reservations'::regclass);
--> statement-breakpoint

-- Every cars header has exactly one reservation (checked at commit, so both rows can be written in
-- either order inside the transaction).
CREATE OR REPLACE FUNCTION app_cars_header_has_detail() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.vertical = 'cars' AND NOT EXISTS (SELECT 1 FROM cars.reservations r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.id) THEN
    RAISE EXCEPTION 'A car order needs its reservation (order %)', NEW.id USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER orders_cars_detail AFTER INSERT ON orders DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.vertical = 'cars') EXECUTE FUNCTION app_cars_header_has_detail();
--> statement-breakpoint

-- 3. People on the booking (declared or verified facts; documents arrive in C4).
CREATE TABLE cars.reservation_drivers (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL,
  customer_id uuid,
  role text NOT NULL DEFAULT 'primary',
  full_name text NOT NULL,
  age smallint NOT NULL,
  resident boolean NOT NULL,
  licence_country char(2) NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  sort smallint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES cars.reservations (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id) ON DELETE SET NULL (customer_id),
  CONSTRAINT reservation_drivers_role CHECK (role IN ('primary','additional')),
  CONSTRAINT reservation_drivers_age CHECK (age BETWEEN 16 AND 110),
  CONSTRAINT reservation_drivers_country CHECK (licence_country ~ '^[A-Z]{2}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX reservation_drivers_one_primary ON cars.reservation_drivers (tenant_id, reservation_id) WHERE role = 'primary';
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.reservation_drivers'::regclass);
--> statement-breakpoint

-- 4. Holds: capacity taken by a reservation for a window (pickup -> return + turnaround).
--    A specific car can never be double-booked (exclusion constraint). Class holds are counted
--    against the class's available cars under an advisory lock (cars.place_hold below).
CREATE TABLE cars.holds (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL,
  class_id uuid NOT NULL,
  vehicle_id uuid,
  during tstzrange NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES cars.reservations (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, class_id) REFERENCES cars.vehicle_classes (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES cars.vehicles (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT holds_no_double_booking EXCLUDE USING gist (tenant_id WITH =, vehicle_id WITH =, during WITH &&) WHERE (vehicle_id IS NOT NULL AND active)
);
--> statement-breakpoint
CREATE UNIQUE INDEX holds_one_active_per_reservation ON cars.holds (tenant_id, reservation_id) WHERE active;
--> statement-breakpoint
CREATE INDEX holds_class_during ON cars.holds USING gist (tenant_id, class_id, during) WHERE active;
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.holds'::regclass);
--> statement-breakpoint

-- Place a hold for a class (vehicle_id null) or a specific car, refusing it when the class has no car
-- left for the window. Runs as the caller (RLS applies); the advisory lock serialises holds per class.
CREATE OR REPLACE FUNCTION cars.place_hold(p_reservation uuid, p_class uuid, p_vehicle uuid, p_from timestamptz, p_to timestamptz, p_overbook_pct integer DEFAULT 0)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_tenant uuid := app_current_tenant();
  v_capacity integer;
  v_taken integer;
  v_allow integer := 0;
  v_id uuid;
BEGIN
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'No tenant in scope'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_tenant::text || ':' || p_class::text, 0));
  SELECT count(*) INTO v_capacity FROM cars.vehicles v
    WHERE v.tenant_id = v_tenant AND v.class_id = p_class AND v.status = 'available'
      AND (v.in_fleet_from IS NULL OR v.in_fleet_from <= p_from::date)
      AND (v.in_fleet_to IS NULL OR v.in_fleet_to >= p_to::date);
  SELECT count(*) INTO v_taken FROM cars.holds h
    WHERE h.tenant_id = v_tenant AND h.class_id = p_class AND h.active AND h.during && tstzrange(p_from, p_to, '[)');
  -- Overbooking never applies to a specific car. (Computed first: PL/pgSQL's IF stops at the first THEN.)
  IF p_vehicle IS NULL THEN
    v_allow := floor(v_capacity * coalesce(p_overbook_pct, 0) / 100.0)::int;
  END IF;
  IF v_taken >= v_capacity + v_allow THEN
    RAISE EXCEPTION 'No car left in this class for these dates' USING ERRCODE = 'P0001', HINT = 'sold_out';
  END IF;
  INSERT INTO cars.holds (tenant_id, reservation_id, class_id, vehicle_id, during)
    VALUES (v_tenant, p_reservation, p_class, p_vehicle, tstzrange(p_from, p_to, '[)'))
    RETURNING id INTO v_id;
  RETURN v_id;
END $$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION cars.place_hold(uuid, uuid, uuid, timestamptz, timestamptz, integer) TO rental_app;

-- C1: the cars vertical's fleet and catalog, in its own schema (one Postgres schema per context).
-- Money columns are minor units with a currency (filled from the workspace when left out).
CREATE SCHEMA IF NOT EXISTS cars;
--> statement-breakpoint
GRANT USAGE ON SCHEMA cars TO rental_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA cars GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO rental_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA cars GRANT USAGE, SELECT ON SEQUENCES TO rental_app;
--> statement-breakpoint
-- Which verticals a workspace runs. Existing workspaces are event rental businesses.
ALTER TABLE tenants ADD COLUMN verticals text[] NOT NULL DEFAULT '{events}';
--> statement-breakpoint
ALTER TABLE tenants ADD CONSTRAINT tenants_verticals CHECK (verticals <@ ARRAY['events','cars']::text[] AND cardinality(verticals) >= 1);
--> statement-breakpoint
CREATE TABLE cars.vehicle_classes (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  code text NOT NULL,
  name text NOT NULL,
  example text,
  booked_as text NOT NULL DEFAULT 'class',
  sort integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT vehicle_classes_code CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,15}$'),
  CONSTRAINT vehicle_classes_booked_as CHECK (booked_as IN ('class','model','vehicle'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX vehicle_classes_code_uq ON cars.vehicle_classes (tenant_id, code);
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.vehicle_classes'::regclass);
--> statement-breakpoint
CREATE TABLE cars.vehicle_models (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  class_id uuid NOT NULL,
  make text NOT NULL,
  model text NOT NULL,
  seats smallint NOT NULL DEFAULT 5,
  doors smallint NOT NULL DEFAULT 4,
  bags smallint NOT NULL DEFAULT 2,
  transmission text NOT NULL DEFAULT 'automatic',
  fuel text NOT NULL DEFAULT 'petrol',
  photo_file_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, class_id) REFERENCES cars.vehicle_classes (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT vehicle_models_transmission CHECK (transmission IN ('automatic','manual')),
  CONSTRAINT vehicle_models_fuel CHECK (fuel IN ('petrol','diesel','hybrid','electric'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX vehicle_models_name_uq ON cars.vehicle_models (tenant_id, lower(make), lower(model));
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.vehicle_models'::regclass);
--> statement-breakpoint
CREATE TABLE cars.vehicles (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  model_id uuid NOT NULL,
  class_id uuid NOT NULL,
  home_location_id uuid NOT NULL,
  plate text NOT NULL,
  plate_emirate text,
  vin text,
  colour text,
  year smallint,
  odometer_km integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'available',
  -- Ownership and cost, so reports can show profit per vehicle.
  ownership text NOT NULL DEFAULT 'owned',
  owner_name text,
  investor_share_bp integer,
  monthly_cost bigint,
  purchase_cost bigint,
  purchased_on date,
  in_fleet_from date,
  in_fleet_to date,
  currency text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, model_id) REFERENCES cars.vehicle_models (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, class_id) REFERENCES cars.vehicle_classes (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, home_location_id) REFERENCES locations (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT vehicles_status CHECK (status IN ('available','maintenance','out_of_service','retired')),
  CONSTRAINT vehicles_ownership CHECK (ownership IN ('owned','leased','investor','hired_in')),
  CONSTRAINT vehicles_investor_share CHECK (investor_share_bp IS NULL OR investor_share_bp BETWEEN 0 AND 10000),
  CONSTRAINT vehicles_investor CHECK (ownership <> 'investor' OR investor_share_bp IS NOT NULL),
  CONSTRAINT vehicles_odometer CHECK (odometer_km >= 0),
  CONSTRAINT vehicles_plate CHECK (length(trim(plate)) BETWEEN 1 AND 20),
  CONSTRAINT vehicles_vin CHECK (vin IS NULL OR vin ~ '^[A-HJ-NPR-Z0-9]{17}$'),
  CONSTRAINT vehicles_fleet_dates CHECK (in_fleet_to IS NULL OR in_fleet_from IS NULL OR in_fleet_to >= in_fleet_from)
);
--> statement-breakpoint
CREATE UNIQUE INDEX vehicles_plate_uq ON cars.vehicles (tenant_id, upper(replace(plate, ' ', '')), coalesce(plate_emirate, ''));
--> statement-breakpoint
CREATE UNIQUE INDEX vehicles_vin_uq ON cars.vehicles (tenant_id, vin) WHERE vin IS NOT NULL;
--> statement-breakpoint
CREATE INDEX vehicles_class_idx ON cars.vehicles (tenant_id, class_id, status);
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.vehicles'::regclass);
--> statement-breakpoint
CREATE TABLE cars.rate_plans (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  code text NOT NULL,
  name text NOT NULL,
  class_id uuid NOT NULL,
  -- null = every branch; a branch plan overrides the workspace plan for that class.
  location_id uuid,
  currency text,
  daily bigint NOT NULL,
  weekly bigint,
  monthly bigint,
  hourly bigint,
  km_per_day integer,
  km_per_month integer,
  excess_per_km bigint NOT NULL DEFAULT 0,
  min_days smallint NOT NULL DEFAULT 1,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, class_id) REFERENCES cars.vehicle_classes (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, location_id) REFERENCES locations (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT rate_plans_amounts CHECK (daily >= 0 AND coalesce(weekly, 0) >= 0 AND coalesce(monthly, 0) >= 0 AND coalesce(hourly, 0) >= 0 AND excess_per_km >= 0),
  CONSTRAINT rate_plans_km CHECK (coalesce(km_per_day, 0) >= 0 AND coalesce(km_per_month, 0) >= 0),
  CONSTRAINT rate_plans_min_days CHECK (min_days BETWEEN 1 AND 365)
);
--> statement-breakpoint
CREATE UNIQUE INDEX rate_plans_code_uq ON cars.rate_plans (tenant_id, code);
--> statement-breakpoint
CREATE UNIQUE INDEX rate_plans_active_uq ON cars.rate_plans (tenant_id, class_id, coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE active;
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.rate_plans'::regclass);
--> statement-breakpoint
CREATE TABLE cars.extras (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  code text NOT NULL,
  label text NOT NULL,
  price bigint NOT NULL,
  per text NOT NULL DEFAULT 'day',
  cap_per_unit bigint,
  taxable boolean NOT NULL DEFAULT true,
  -- Tracked stock (child seats): null = not tracked.
  stock integer,
  currency text,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT extras_per CHECK (per IN ('day','rental')),
  CONSTRAINT extras_amounts CHECK (price >= 0 AND coalesce(cap_per_unit, 0) >= 0 AND coalesce(stock, 0) >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX extras_code_uq ON cars.extras (tenant_id, code);
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.extras'::regclass);
--> statement-breakpoint
CREATE TABLE cars.protection_plans (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  code text NOT NULL,
  label text NOT NULL,
  per_day bigint NOT NULL,
  -- What the customer still owes after damage with this plan (0 = no excess).
  excess bigint,
  currency text,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT protection_amounts CHECK (per_day >= 0 AND coalesce(excess, 0) >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX protection_code_uq ON cars.protection_plans (tenant_id, code);
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.protection_plans'::regclass);
--> statement-breakpoint
CREATE TABLE cars.delivery_zones (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  location_id uuid NOT NULL,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'radius',
  radius_km numeric(6,2),
  polygon jsonb,
  fee bigint NOT NULL DEFAULT 0,
  is_airport boolean NOT NULL DEFAULT false,
  currency text,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES locations (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT delivery_zones_kind CHECK (kind IN ('radius','polygon')),
  CONSTRAINT delivery_zones_shape CHECK ((kind = 'radius' AND radius_km > 0) OR (kind = 'polygon' AND polygon IS NOT NULL)),
  CONSTRAINT delivery_zones_fee CHECK (fee >= 0)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.delivery_zones'::regclass);
--> statement-breakpoint
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['vehicles','rate_plans','extras','protection_plans','delivery_zones'] LOOP
    EXECUTE format('ALTER TABLE cars.%I ADD CONSTRAINT %I CHECK (currency IS NULL OR currency ~ ''^[A-Z]{3}$'')', tbl, tbl || '_currency_iso');
    EXECUTE format('CREATE TRIGGER fill_currency BEFORE INSERT ON cars.%I FOR EACH ROW EXECUTE FUNCTION app_fill_currency()', tbl);
  END LOOP;
END $$;

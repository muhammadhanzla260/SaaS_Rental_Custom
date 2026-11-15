-- What car rental businesses record about each car: identity (chassis/VIN, engine number), the car
-- itself (body type, seats, gearbox, fuel), registration (plate code, category, Mulkiya number and
-- expiry), insurance (company, policy, expiry) and tracking (Salik tag, GPS device).
ALTER TABLE cars.vehicles ADD COLUMN body_type text;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN engine_number text;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN seats smallint;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN doors smallint;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN transmission text;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN fuel text;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN plate_code text;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN plate_category text NOT NULL DEFAULT 'rental';
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN registration_number text;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN registration_expiry date;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN insurance_company text;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN insurance_policy text;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN insurance_expiry date;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN salik_tag text;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD COLUMN gps_device_id text;
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD CONSTRAINT vehicles_body_type CHECK (body_type IS NULL OR body_type IN ('sedan','hatchback','suv','crossover','coupe','convertible','pickup','van','minivan','wagon','bus','truck','other'));
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD CONSTRAINT vehicles_transmission CHECK (transmission IS NULL OR transmission IN ('automatic','manual'));
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD CONSTRAINT vehicles_fuel CHECK (fuel IS NULL OR fuel IN ('petrol','diesel','hybrid','electric'));
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD CONSTRAINT vehicles_plate_category CHECK (plate_category IN ('private','rental','commercial','other'));
--> statement-breakpoint
ALTER TABLE cars.vehicles ADD CONSTRAINT vehicles_seats CHECK (seats IS NULL OR seats BETWEEN 1 AND 60);
--> statement-breakpoint
CREATE INDEX vehicles_registration_expiry ON cars.vehicles (tenant_id, registration_expiry) WHERE status <> 'retired';
--> statement-breakpoint
CREATE INDEX vehicles_insurance_expiry ON cars.vehicles (tenant_id, insurance_expiry) WHERE status <> 'retired';

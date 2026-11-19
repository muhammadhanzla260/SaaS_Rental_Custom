-- C5: hand-over and return inspections. One of each per booking: odometer, fuel (eighths), photos by
-- angle, damage marks, notes, the customer's acknowledgement. client_ref makes a retried or offline-
-- queued submit idempotent. Evidence for disputes: the app never changes or deletes them.
CREATE TABLE cars.inspections (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL,
  vehicle_id uuid NOT NULL,
  kind text NOT NULL,
  odometer_km integer NOT NULL,
  fuel_eighths smallint NOT NULL,
  photos jsonb NOT NULL DEFAULT '[]',
  damage jsonb NOT NULL DEFAULT '[]',
  notes text,
  signature_file_id uuid,
  override_reason text,
  client_ref text,
  performed_by_user_id text,
  performed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES cars.reservations (tenant_id, id),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES cars.vehicles (tenant_id, id),
  FOREIGN KEY (tenant_id, signature_file_id) REFERENCES public.files (tenant_id, id),
  CONSTRAINT inspections_kind CHECK (kind IN ('handover','return')),
  CONSTRAINT inspections_odometer CHECK (odometer_km BETWEEN 0 AND 2000000),
  CONSTRAINT inspections_fuel CHECK (fuel_eighths BETWEEN 0 AND 8),
  CONSTRAINT inspections_photos CHECK (jsonb_typeof(photos) = 'array'),
  CONSTRAINT inspections_damage CHECK (jsonb_typeof(damage) = 'array')
);
--> statement-breakpoint
CREATE UNIQUE INDEX inspections_one_each ON cars.inspections (tenant_id, reservation_id, kind);
--> statement-breakpoint
CREATE UNIQUE INDEX inspections_client_ref ON cars.inspections (tenant_id, client_ref) WHERE client_ref IS NOT NULL;
--> statement-breakpoint
CREATE INDEX inspections_vehicle ON cars.inspections (tenant_id, vehicle_id, performed_at);
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.inspections'::regclass);
--> statement-breakpoint
REVOKE UPDATE, DELETE ON cars.inspections FROM rental_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cars.inspections_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Inspections are evidence and cannot be changed or deleted' USING ERRCODE = 'check_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER inspections_no_change BEFORE UPDATE OR DELETE ON cars.inspections FOR EACH ROW EXECUTE FUNCTION cars.inspections_immutable();

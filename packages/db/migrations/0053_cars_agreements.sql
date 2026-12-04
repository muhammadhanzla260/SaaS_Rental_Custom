-- C4: signed car rental agreements. The exact text the customer saw, its hash, the terms fingerprint
-- locked at confirm, who signed, how and where. Never changed or deleted by the app (a changed booking
-- is signed again); a workspace purge may cascade.
CREATE TABLE cars.agreements (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL,
  version integer NOT NULL,
  body_text text NOT NULL,
  body_hash text NOT NULL,
  terms_hash text,
  signer_name text NOT NULL,
  reservation_driver_id uuid,
  signature_file_id uuid NOT NULL,
  method text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  ip text,
  user_agent text,
  signed_by_user_id text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, reservation_id) REFERENCES cars.reservations (tenant_id, id),
  FOREIGN KEY (tenant_id, reservation_driver_id) REFERENCES cars.reservation_drivers (tenant_id, id),
  FOREIGN KEY (tenant_id, signature_file_id) REFERENCES public.files (tenant_id, id),
  CONSTRAINT agreements_method CHECK (method IN ('counter','link')),
  CONSTRAINT agreements_hash CHECK (body_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX agreements_version ON cars.agreements (tenant_id, reservation_id, version);
--> statement-breakpoint
SELECT app_enable_tenant_rls('cars.agreements'::regclass);
--> statement-breakpoint
REVOKE UPDATE, DELETE ON cars.agreements FROM rental_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cars.agreements_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Depth > 1: the cascade of a workspace purge.
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Signed agreements cannot be changed or deleted' USING ERRCODE = 'check_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER agreements_no_change BEFORE UPDATE OR DELETE ON cars.agreements FOR EACH ROW EXECUTE FUNCTION cars.agreements_immutable();

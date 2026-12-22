-- Association forms are recognised by their catalog key too, not only by their source (QA JG-07): the database
-- refuses a Texas REALTORS catalog form (txr_*, tar_*) for a workspace not switched on, however it is labelled.
CREATE OR REPLACE FUNCTION property.form_template_association() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.source = 'association' OR NEW.catalog_key ~ '^(txr|tar)_') AND NOT EXISTS (
    SELECT 1 FROM property.association_access a WHERE a.tenant_id = NEW.tenant_id AND a.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'association forms are not switched on for this workspace' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

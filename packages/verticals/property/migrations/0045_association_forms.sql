-- Association forms (Texas REALTORS) and boxes placed on flat PDFs. Additive.
-- association_access: a workspace whose broker we checked is a member of the association. Only members may use
--   its forms (each form says so), so the forms are switched on per workspace by Rent Hatch, never by the
--   workspace itself: the app can read this table but not write it (apps/property/scripts/association-access.mjs).
-- form_templates.fields: may now change after upload, for boxes drawn on a PDF that has no fill-in fields
--   (zipForm exports flat PDFs). The file itself still never changes.
CREATE TABLE property.association_access (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  association text NOT NULL CHECK (association IN ('texas_realtors')),
  -- How we checked: the member's NRDS or association ID, their local board, and who checked.
  member_id text NOT NULL CHECK (length(member_id) BETWEEN 1 AND 40),
  board text CHECK (board IS NULL OR length(board) <= 80),
  note text CHECK (note IS NULL OR length(note) <= 500),
  granted_by text NOT NULL CHECK (length(granted_by) BETWEEN 1 AND 80),
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id, association)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.association_access'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.association_access'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.association_access FROM rental_app;
--> statement-breakpoint
GRANT SELECT ON property.association_access TO rental_app;
--> statement-breakpoint
-- An association form is added only by a workspace switched on for it (the app checks too; this is the backstop).
CREATE FUNCTION property.form_template_association() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source = 'association' AND NOT EXISTS (
    SELECT 1 FROM property.association_access a WHERE a.tenant_id = NEW.tenant_id AND a.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'association forms are not switched on for this workspace' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER form_template_association BEFORE INSERT ON property.form_templates FOR EACH ROW EXECUTE FUNCTION property.form_template_association();
--> statement-breakpoint
GRANT UPDATE (fields) ON property.form_templates TO rental_app;

-- Documents and photos attached to properties, leases, people and (later) work orders, and vendor details.
-- Additive: two new tables. The bytes live in public.files; a document row says what the file is about
-- and who outside the office may see it.
CREATE TABLE property.documents (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN ('property','lease','owner','tenant','vendor','work_order')),
  subject_id uuid NOT NULL,
  -- The property the subject belongs to, when it has one: lets an owner see what is shared about their home.
  property_id uuid,
  kind text NOT NULL CHECK (kind IN ('lease','agreement','inspection','photo','invoice','receipt','w9','insurance','license','notice','id','other')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  share_owner boolean NOT NULL DEFAULT false,
  share_tenant boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_by text,
  removed_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES public.files (tenant_id, id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property.properties (tenant_id, id),
  CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
--> statement-breakpoint
CREATE INDEX documents_subject ON property.documents (tenant_id, subject_type, subject_id) WHERE removed_at IS NULL;
--> statement-breakpoint
CREATE INDEX documents_property ON property.documents (tenant_id, property_id) WHERE removed_at IS NULL;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.documents'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.documents'::regclass);
--> statement-breakpoint
-- Owners see what is shared with owners about their homes or about themselves; tenants see what is shared
-- with tenants about their lease, their current home or themselves.
SELECT app_enable_portal_read('property.documents'::regclass, $r$removed_at IS NULL AND (
  (share_owner AND ((property_id IS NOT NULL AND property.owner_has_property(property_id)) OR (subject_type = 'owner' AND subject_id = public.app_portal_owner())))
  OR (share_tenant AND ((subject_type = 'lease' AND property.tenant_has_lease(subject_id))
    OR (subject_type = 'property' AND property.tenant_has_property(subject_id))
    OR (subject_type = 'tenant' AND subject_id = public.app_portal_tenant()))))$r$);
--> statement-breakpoint
REVOKE ALL ON property.documents FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.documents TO rental_app;
--> statement-breakpoint
-- What a document is about never changes; a removed document stays removed (kept for the record).
CREATE FUNCTION property.document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.removed_at IS NOT NULL THEN RAISE EXCEPTION 'DOCUMENT_REMOVED: a removed document cannot change' USING ERRCODE = 'check_violation'; END IF;
  IF NEW.file_id <> OLD.file_id OR NEW.subject_type <> OLD.subject_type OR NEW.subject_id <> OLD.subject_id
     OR NEW.property_id IS DISTINCT FROM OLD.property_id OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'DOCUMENT_FIXED: upload it again instead' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER document_guard BEFORE UPDATE ON property.documents FOR EACH ROW EXECUTE FUNCTION property.document_guard();
--> statement-breakpoint
CREATE TRIGGER document_no_delete BEFORE DELETE ON property.documents FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- Vendor details for a person or company with the 'vendor' role. Staff only for now.
CREATE TABLE property.vendors (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  party_id uuid NOT NULL,
  trade text NOT NULL CHECK (length(trade) BETWEEN 1 AND 80),
  license_number text CHECK (length(license_number) <= 80),
  insurance_expires_on date,
  w9_status text NOT NULL DEFAULT 'missing' CHECK (w9_status IN ('missing','requested','received')),
  tax_id_last4 text CHECK (tax_id_last4 ~ '^[0-9]{4}$'),
  gets_1099 boolean NOT NULL DEFAULT true,
  notes text CHECK (length(notes) <= 2000),
  active boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  updated_at timestamptz,
  PRIMARY KEY (tenant_id, party_id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.customers (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.vendors'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.vendors'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.vendors FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON property.vendors TO rental_app;
--> statement-breakpoint
CREATE TRIGGER vendor_no_delete BEFORE DELETE ON property.vendors FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();

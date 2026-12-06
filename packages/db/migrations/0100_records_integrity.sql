-- QA (John, 6 Dec 2026) on the business-plan gap build: legal holds reach a party's and a lease's
-- related records, cover every change to a held document (not only removal), and can be released only
-- by the business owner; decided records and the destruction log cannot be rewritten; a vendor-late
-- alert goes once per job; one move-in and one move-out inspection per lease.

-- Is a document (by its subject and property) covered by an active legal hold?
CREATE FUNCTION property.document_held(p_tenant uuid, p_subject_type text, p_subject_id uuid, p_property_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM property.legal_holds h
    WHERE h.tenant_id = p_tenant AND h.released_at IS NULL AND (
      h.subject_type = 'workspace'
      OR h.subject_id = p_subject_id
      OR (p_property_id IS NOT NULL AND h.subject_id = p_property_id)
      -- A lease hold covers the lease's repair jobs.
      OR (h.subject_type = 'lease' AND p_subject_type = 'work_order' AND EXISTS (
            SELECT 1 FROM property.work_orders w WHERE w.tenant_id = p_tenant AND w.id = p_subject_id AND w.lease_id = h.subject_id))
      -- A party hold covers their leases, the homes they own, and jobs they did as a vendor.
      OR (h.subject_type = 'party' AND (
            (p_subject_type = 'lease' AND EXISTS (
              SELECT 1 FROM property.leases l WHERE l.tenant_id = p_tenant AND l.id = p_subject_id AND l.tenant_party_id = h.subject_id))
         OR (p_property_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM property.ownership_sets s JOIN property.ownership_shares o ON o.tenant_id = s.tenant_id AND o.ownership_set_id = s.id
              WHERE s.tenant_id = p_tenant AND s.property_id = p_property_id AND o.owner_party_id = h.subject_id))
         OR (p_subject_type = 'work_order' AND EXISTS (
              SELECT 1 FROM property.work_orders w WHERE w.tenant_id = p_tenant AND w.id = p_subject_id AND w.vendor_party_id = h.subject_id))
         OR (p_subject_type = 'lease' AND EXISTS (
              SELECT 1 FROM property.work_orders w WHERE w.tenant_id = p_tenant AND w.lease_id = p_subject_id AND w.vendor_party_id = h.subject_id))))
    ))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.document_held(uuid, text, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.document_held(uuid, text, uuid, uuid) TO rental_app;
--> statement-breakpoint
-- A held document cannot be removed, renamed, re-shared or re-filed.
CREATE OR REPLACE FUNCTION property.legal_hold_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.removed_at IS NULL AND property.document_held(OLD.tenant_id, OLD.subject_type, OLD.subject_id, OLD.property_id) THEN
    RAISE EXCEPTION 'LEGAL_HOLD: this record is under a legal hold and cannot be changed or removed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- A hold keeps its subject and reason; it is released once, by an active business owner of the workspace.
CREATE FUNCTION property.legal_holds_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'IMMUTABLE: a released legal hold cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.subject_type IS DISTINCT FROM OLD.subject_type OR NEW.subject_id IS DISTINCT FROM OLD.subject_id OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.placed_by IS DISTINCT FROM OLD.placed_by OR NEW.placed_at IS DISTINCT FROM OLD.placed_at OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'IMMUTABLE: a legal hold keeps its subject and reason' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.released_at IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.memberships m WHERE m.tenant_id = OLD.tenant_id AND m.user_id = NEW.released_by AND m.role = 'owner' AND m.status = 'active') THEN
    RAISE EXCEPTION 'OWNER_ONLY: only the business owner can release a legal hold' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER legal_holds_guard BEFORE UPDATE ON property.legal_holds FOR EACH ROW EXECUTE FUNCTION property.legal_holds_guard();
--> statement-breakpoint
-- Decided requests, closed disputes and closed complaints are the record: they do not change.
CREATE FUNCTION property.decided_record_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.status = ANY (TG_ARGV) THEN
    RAISE EXCEPTION 'IMMUTABLE: this record is closed and cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER accommodation_requests_decided BEFORE UPDATE ON property.accommodation_requests FOR EACH ROW EXECUTE FUNCTION property.decided_record_guard('approved', 'alternative', 'denied', 'withdrawn');
--> statement-breakpoint
CREATE TRIGGER disputes_decided BEFORE UPDATE ON property.disputes FOR EACH ROW EXECUTE FUNCTION property.decided_record_guard('resolved', 'rejected');
--> statement-breakpoint
CREATE TRIGGER complaints_decided BEFORE UPDATE ON property.complaints FOR EACH ROW EXECUTE FUNCTION property.decided_record_guard('closed');
--> statement-breakpoint
-- The destruction log is append-only.
REVOKE UPDATE ON property.disposal_log FROM rental_app;
--> statement-breakpoint
ALTER TABLE property.work_orders ADD COLUMN vendor_escalated_at timestamptz;
--> statement-breakpoint
CREATE UNIQUE INDEX inspections_one_per_lease ON property.inspections (tenant_id, lease_id, kind) WHERE lease_id IS NOT NULL AND kind IN ('move_in', 'move_out');

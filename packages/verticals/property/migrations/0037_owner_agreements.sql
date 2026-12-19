-- The proposal and management agreement an owner signs (or turns down) from a private link. One row per
-- sending; the terms and the document fingerprint are kept as sent. Additive.
CREATE TABLE property.owner_agreements (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','signed','declined','void')),
  token_hash text NOT NULL UNIQUE,
  token_sealed text NOT NULL,
  token_expires timestamptz NOT NULL,
  file_id uuid NOT NULL,
  document_sha256 text NOT NULL,
  terms jsonb NOT NULL,
  first_viewed_at timestamptz,
  signer_name text CHECK (signer_name IS NULL OR length(signer_name) <= 120),
  signer_title text CHECK (signer_title IS NULL OR length(signer_title) <= 120),
  signer_ip text,
  signed_at timestamptz,
  declined_at timestamptz,
  decline_reason text CHECK (decline_reason IS NULL OR length(decline_reason) <= 500),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, lead_id) REFERENCES property.owner_leads (tenant_id, id),
  CHECK ((status = 'signed') = (signed_at IS NOT NULL AND signer_name IS NOT NULL)),
  CHECK ((status = 'declined') = (declined_at IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX owner_agreements_one_open ON property.owner_agreements (tenant_id, lead_id) WHERE status = 'sent';
--> statement-breakpoint
CREATE INDEX owner_agreements_lead ON property.owner_agreements (tenant_id, lead_id, created_at);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.owner_agreements'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.owner_agreements'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.owner_agreements FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.owner_agreements TO rental_app;
--> statement-breakpoint
-- What was sent (terms, document, link) is never rewritten.
GRANT UPDATE (status, first_viewed_at, signer_name, signer_title, signer_ip, signed_at, declined_at, decline_reason) ON property.owner_agreements TO rental_app;
--> statement-breakpoint
CREATE TRIGGER owner_agreement_no_delete BEFORE DELETE ON property.owner_agreements FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
CREATE FUNCTION property.owner_agreement_for_token(p_hash text) RETURNS TABLE (tenant_id uuid, agreement_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.tenant_id, a.id FROM property.owner_agreements a
  WHERE a.token_hash = p_hash AND (a.status IN ('signed','declined') OR (a.status = 'sent' AND a.token_expires > now()))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.owner_agreement_for_token(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.owner_agreement_for_token(text) TO rental_app;

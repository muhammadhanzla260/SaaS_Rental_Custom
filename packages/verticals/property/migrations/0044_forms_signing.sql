-- Forms and e-signature. Additive.
-- form_templates: the workspace's form library. Each row is one version of one form (a TREC notice, a
--   Texas REALTORS form exported from zipForm, an attorney's form, the broker's own). A new version is a new
--   row in the same family; the file of a version is never changed.
-- signing_packets: one or more documents sent together to one or more signers, about a lease or an owner.
-- packet_documents: each document in a packet: the filled copy sent, then the signed copy made from it.
-- packet_signers: who signs, in which order, each with their own private link and email code.
-- packet_events: the signing history (sent, opened, code checked, consent, signed). Append-only.
-- documents.form_template_family: a document signed outside Rent Hatch (zipForm, Authentisign, paper) that
--   stands for a required form.
-- properties.flood: the landlord's answers for the flood notice (Texas Property Code 92.0135).
CREATE TABLE property.form_templates (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  family_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  kind text NOT NULL CHECK (kind IN ('owner_agreement','lease','application','addendum','notice','other')),
  source text NOT NULL CHECK (source IN ('trec','association','attorney','broker')),
  catalog_key text CHECK (catalog_key IS NULL OR length(catalog_key) <= 40),
  form_code text CHECK (form_code IS NULL OR length(form_code) <= 40),
  effective_on date,
  required_for text CHECK (required_for IS NULL OR required_for IN ('owner','lease')),
  signer_roles text[] NOT NULL DEFAULT '{}',
  file_id uuid NOT NULL,
  file_sha256 text NOT NULL,
  fields jsonb NOT NULL DEFAULT '[]',
  mapping jsonb NOT NULL DEFAULT '{}',
  -- When a person last checked and saved what each field fills with. A form is sent only once checked.
  reviewed_at timestamptz,
  active boolean NOT NULL DEFAULT true,
  replaced_by uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (signer_roles <@ ARRAY['tenant','owner','agent']::text[])
);
--> statement-breakpoint
CREATE UNIQUE INDEX form_templates_one_active ON property.form_templates (tenant_id, family_id) WHERE active;
--> statement-breakpoint
CREATE INDEX form_templates_catalog ON property.form_templates (tenant_id, catalog_key) WHERE catalog_key IS NOT NULL;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.form_templates'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.form_templates'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.form_templates FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.form_templates TO rental_app;
--> statement-breakpoint
-- The file and what the form is are fixed once uploaded: a change of wording is a new version.
GRANT UPDATE (name, required_for, signer_roles, mapping, reviewed_at, active, replaced_by, updated_at) ON property.form_templates TO rental_app;
--> statement-breakpoint
CREATE TABLE property.signing_packets (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  number text NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN ('lease','owner_lead')),
  subject_id uuid NOT NULL,
  property_id uuid,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','completed','declined','void')),
  provider text NOT NULL DEFAULT 'rent_hatch',
  expires_at timestamptz NOT NULL,
  completed_at timestamptz,
  void_reason text CHECK (void_reason IS NULL OR length(void_reason) <= 500),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX signing_packets_subject ON property.signing_packets (tenant_id, subject_type, subject_id, created_at);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.signing_packets'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.signing_packets'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.signing_packets FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.signing_packets TO rental_app;
--> statement-breakpoint
GRANT UPDATE (status, completed_at, void_reason, expires_at) ON property.signing_packets TO rental_app;
--> statement-breakpoint
CREATE TRIGGER signing_packet_no_delete BEFORE DELETE ON property.signing_packets FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- A finished packet stays finished: completed, declined and cancelled are final.
CREATE FUNCTION property.signing_packet_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'sent' AND (NEW.status, NEW.completed_at, NEW.void_reason, NEW.expires_at) IS DISTINCT FROM (OLD.status, OLD.completed_at, OLD.void_reason, OLD.expires_at) THEN
    RAISE EXCEPTION 'PACKET_FINAL: a finished packet cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER signing_packet_final BEFORE UPDATE ON property.signing_packets FOR EACH ROW EXECUTE FUNCTION property.signing_packet_final();
--> statement-breakpoint
CREATE TABLE property.packet_documents (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  packet_id uuid NOT NULL,
  sort int NOT NULL DEFAULT 0,
  template_id uuid,
  family_id uuid,
  source_document_id uuid,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  file_id uuid NOT NULL,
  sha256 text NOT NULL,
  -- The data filled in when it was sent: the signed copy is made from these, not from today's records.
  filled jsonb NOT NULL DEFAULT '{}',
  -- What each field filled with when it was sent (the form's matching can change later).
  mapping jsonb NOT NULL DEFAULT '{}',
  signed_file_id uuid,
  signed_sha256 text,
  signed_document_id uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packet_id) REFERENCES property.signing_packets (tenant_id, id),
  CHECK (template_id IS NOT NULL OR source_document_id IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX packet_documents_packet ON property.packet_documents (tenant_id, packet_id, sort);
--> statement-breakpoint
CREATE INDEX packet_documents_signed_sha ON property.packet_documents (signed_sha256) WHERE signed_sha256 IS NOT NULL;
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.packet_documents'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.packet_documents'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.packet_documents FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.packet_documents TO rental_app;
--> statement-breakpoint
-- What was sent is never rewritten; only the signed copy is added once.
GRANT UPDATE (signed_file_id, signed_sha256, signed_document_id) ON property.packet_documents TO rental_app;
--> statement-breakpoint
CREATE TRIGGER packet_document_no_delete BEFORE DELETE ON property.packet_documents FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- A signed copy is made once and never replaced.
CREATE FUNCTION property.packet_document_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.signed_file_id IS NOT NULL AND (NEW.signed_file_id, NEW.signed_sha256, NEW.signed_document_id) IS DISTINCT FROM (OLD.signed_file_id, OLD.signed_sha256, OLD.signed_document_id) THEN
    RAISE EXCEPTION 'SIGNED_COPY_FIXED: a signed copy cannot be replaced' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER packet_document_fixed BEFORE UPDATE ON property.packet_documents FOR EACH ROW EXECUTE FUNCTION property.packet_document_fixed();
--> statement-breakpoint
CREATE TABLE property.packet_signers (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  packet_id uuid NOT NULL,
  sort int NOT NULL DEFAULT 0,
  role text NOT NULL CHECK (role IN ('tenant','owner','agent')),
  party_id uuid,
  user_id text,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 200),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','sent','signed','declined','void')),
  token_hash text UNIQUE,
  token_sealed text,
  code_hash text,
  code_expires timestamptz,
  code_tries int NOT NULL DEFAULT 0,
  verified_at timestamptz,
  first_viewed_at timestamptz,
  consent_text text,
  consent_at timestamptz,
  signature_text text CHECK (signature_text IS NULL OR length(signature_text) <= 120),
  signer_title text CHECK (signer_title IS NULL OR length(signer_title) <= 120),
  signed_at timestamptz,
  signed_ip text,
  signed_agent text CHECK (signed_agent IS NULL OR length(signed_agent) <= 400),
  declined_at timestamptz,
  decline_reason text CHECK (decline_reason IS NULL OR length(decline_reason) <= 500),
  reminded_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packet_id) REFERENCES property.signing_packets (tenant_id, id),
  CHECK ((status = 'signed') = (signed_at IS NOT NULL AND signature_text IS NOT NULL AND consent_at IS NOT NULL)),
  CHECK ((status = 'declined') = (declined_at IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX packet_signers_packet ON property.packet_signers (tenant_id, packet_id, sort);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.packet_signers'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.packet_signers'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.packet_signers FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.packet_signers TO rental_app;
--> statement-breakpoint
GRANT UPDATE (status, token_hash, token_sealed, code_hash, code_expires, code_tries, verified_at, first_viewed_at, consent_text, consent_at, signature_text, signer_title,
  signed_at, signed_ip, signed_agent, declined_at, decline_reason, reminded_at) ON property.packet_signers TO rental_app;
--> statement-breakpoint
CREATE TRIGGER packet_signer_no_delete BEFORE DELETE ON property.packet_signers FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
-- A signature, once made, is kept exactly as it was made.
CREATE FUNCTION property.packet_signer_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'signed' AND (NEW.status, NEW.name, NEW.email, NEW.verified_at, NEW.consent_text, NEW.consent_at, NEW.signature_text, NEW.signer_title, NEW.signed_at, NEW.signed_ip, NEW.signed_agent)
     IS DISTINCT FROM (OLD.status, OLD.name, OLD.email, OLD.verified_at, OLD.consent_text, OLD.consent_at, OLD.signature_text, OLD.signer_title, OLD.signed_at, OLD.signed_ip, OLD.signed_agent) THEN
    RAISE EXCEPTION 'SIGNATURE_FIXED: a signature cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER packet_signer_fixed BEFORE UPDATE ON property.packet_signers FOR EACH ROW EXECUTE FUNCTION property.packet_signer_fixed();
--> statement-breakpoint
CREATE TABLE property.packet_events (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  packet_id uuid NOT NULL,
  signer_id uuid,
  event text NOT NULL CHECK (event IN ('created','sent','viewed','code_sent','code_failed','code_verified','consented','signed','declined','completed','voided','reminded')),
  at timestamptz NOT NULL DEFAULT now(),
  ip text,
  agent text CHECK (agent IS NULL OR length(agent) <= 400),
  detail jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packet_id) REFERENCES property.signing_packets (tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX packet_events_packet ON property.packet_events (tenant_id, packet_id, at);
--> statement-breakpoint
-- Reminders and the code lockout look up one signer's events.
CREATE INDEX packet_events_signer ON property.packet_events (tenant_id, signer_id, event, at);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.packet_events'::regclass);
--> statement-breakpoint
SELECT app_enable_portal_deny('property.packet_events'::regclass);
--> statement-breakpoint
REVOKE ALL ON property.packet_events FROM rental_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON property.packet_events TO rental_app;
--> statement-breakpoint
CREATE TRIGGER packet_event_immutable BEFORE UPDATE OR DELETE ON property.packet_events FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
ALTER TABLE property.documents ADD COLUMN form_template_family uuid;
--> statement-breakpoint
-- The few documents that stand for a form, found per lease or owner.
CREATE INDEX documents_signed_elsewhere ON property.documents (tenant_id, subject_type, subject_id) WHERE form_template_family IS NOT NULL;
--> statement-breakpoint
ALTER TABLE property.properties ADD COLUMN flood jsonb;
--> statement-breakpoint
-- A signer's private link, from any workspace: the token is the permission.
CREATE FUNCTION property.packet_signer_for_token(p_hash text) RETURNS TABLE (tenant_id uuid, signer_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.tenant_id, s.id FROM property.packet_signers s JOIN property.signing_packets p ON p.tenant_id = s.tenant_id AND p.id = s.packet_id
  WHERE s.token_hash = p_hash AND s.status IN ('sent','signed','declined') AND (p.status <> 'sent' OR p.expires_at > now())
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.packet_signer_for_token(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.packet_signer_for_token(text) TO rental_app;
--> statement-breakpoint
-- The public check of a signed copy: only whether it is genuine, never what it says.
CREATE FUNCTION property.signed_copy_for_sha(p_sha text) RETURNS TABLE (business text, title text, packet_number text, completed_at timestamptz, signers text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.name, d.title, p.number, p.completed_at,
    (SELECT array_agg(s.name || ' (' || to_char(s.signed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC)' ORDER BY s.sort) FROM property.packet_signers s WHERE s.tenant_id = p.tenant_id AND s.packet_id = p.id AND s.status = 'signed')
  FROM property.packet_documents d JOIN property.signing_packets p ON p.tenant_id = d.tenant_id AND p.id = d.packet_id JOIN public.tenants t ON t.id = d.tenant_id
  WHERE d.signed_sha256 = p_sha AND p.status = 'completed' LIMIT 1
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION property.signed_copy_for_sha(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.signed_copy_for_sha(text) TO rental_app;

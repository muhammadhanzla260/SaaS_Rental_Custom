-- Forms at every step with owners and tenants. Additive.
-- signing_packets: may also be about an application (the applicant signs the application form) or a home
--   (its owner signs, for an owner already on the books: a new listing agreement, a renewal).
-- documents: may be about an application (its signed papers stay with it; no portal sees them).
-- form_templates.required_for: 'move_in', a form the tenant signs at move-in (the condition form).
-- properties.use: residential or commercial, so the right forms are offered; county and ZIP fill the forms.
ALTER TABLE property.signing_packets DROP CONSTRAINT signing_packets_subject_type_check;
--> statement-breakpoint
ALTER TABLE property.signing_packets ADD CONSTRAINT signing_packets_subject_type_check
  CHECK (subject_type IN ('lease','owner_lead','application','property')) NOT VALID;
--> statement-breakpoint
ALTER TABLE property.signing_packets VALIDATE CONSTRAINT signing_packets_subject_type_check;
--> statement-breakpoint
ALTER TABLE property.documents DROP CONSTRAINT documents_subject_type_check;
--> statement-breakpoint
ALTER TABLE property.documents ADD CONSTRAINT documents_subject_type_check
  CHECK (subject_type IN ('property','lease','owner','tenant','vendor','work_order','owner_lead','application')) NOT VALID;
--> statement-breakpoint
ALTER TABLE property.documents VALIDATE CONSTRAINT documents_subject_type_check;
--> statement-breakpoint
ALTER TABLE property.form_templates DROP CONSTRAINT form_templates_required_for_check;
--> statement-breakpoint
ALTER TABLE property.form_templates ADD CONSTRAINT form_templates_required_for_check
  CHECK (required_for IS NULL OR required_for IN ('owner','lease','move_in')) NOT VALID;
--> statement-breakpoint
ALTER TABLE property.form_templates VALIDATE CONSTRAINT form_templates_required_for_check;
--> statement-breakpoint
ALTER TABLE property.properties
  ADD COLUMN use text NOT NULL DEFAULT 'residential' CHECK (use IN ('residential','commercial')),
  ADD COLUMN county text CHECK (county IS NULL OR length(county) <= 80),
  ADD COLUMN postal_code text CHECK (postal_code IS NULL OR postal_code ~ '^[0-9]{5}(-[0-9]{4})?$');

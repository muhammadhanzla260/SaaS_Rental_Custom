-- Owners can send photos and papers: with the public inquiry form (kept on the lead) and from their portal.
-- Additive: a document may now also be about an owner lead. No portal sees lead files; they are for the office.
ALTER TABLE property.documents DROP CONSTRAINT documents_subject_type_check;
--> statement-breakpoint
ALTER TABLE property.documents ADD CONSTRAINT documents_subject_type_check
  CHECK (subject_type IN ('property','lease','owner','tenant','vendor','work_order','owner_lead')) NOT VALID;
--> statement-breakpoint
ALTER TABLE property.documents VALIDATE CONSTRAINT documents_subject_type_check;

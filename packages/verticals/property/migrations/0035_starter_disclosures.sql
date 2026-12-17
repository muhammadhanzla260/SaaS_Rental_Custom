-- QA QM-LIVE-03: the starter disclosures ended with a note to staff ("Placeholder wording: have Texas counsel
-- review before use") that applicants and tenants could read. The note goes from every disclosure nobody in the
-- workspace has edited; the new wording is a new version, as the history rule asks. Staff see "Starter wording,
-- not reviewed" on the Leasing page instead (updated_by = 'system').
UPDATE property.disclosures
  SET body = replace(body, E'\n\n[Placeholder wording: have Texas counsel review before use.]', ''), version = version + 1, updated_at = now()
  WHERE updated_by = 'system' AND body LIKE '%[Placeholder wording: have Texas counsel review before use.]';
--> statement-breakpoint
-- QA JL-08: these run with the owner's rights and are only for the app's own role.
REVOKE ALL ON FUNCTION property.owner_has_property(uuid), property.owner_has_batch(uuid), property.allocation_limits() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION property.owner_has_property(uuid), property.owner_has_batch(uuid) TO rental_app;

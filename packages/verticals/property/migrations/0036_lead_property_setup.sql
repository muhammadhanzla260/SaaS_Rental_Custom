-- The home an owner lead is about: its name, code, city, state and fee terms, kept on the lead so the
-- property can be created automatically when the agreement is signed. Additive and optional.
ALTER TABLE property.owner_leads ADD COLUMN property_setup jsonb;

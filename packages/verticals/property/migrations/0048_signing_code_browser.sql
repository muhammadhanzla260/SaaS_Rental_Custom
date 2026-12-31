-- A confirmed signing code holds only in the browser that typed it (QA DR-10): the same link opened in another
-- browser asks for a code again. The browser keeps a random secret in a cookie; this is its hash.
ALTER TABLE property.packet_signers ADD COLUMN IF NOT EXISTS verified_browser text;
--> statement-breakpoint
GRANT UPDATE (verified_browser) ON property.packet_signers TO rental_app;

-- The property product's own schema (docs/three-apps/plan.md section 3.4, task S2-03). Property tables live here;
-- platform tables (tenants, memberships, auth, audit, files, settings, outbox...) come from the platform
-- folder, which runs first on every product database. Nobody but the owner and the runtime role uses it.
CREATE SCHEMA IF NOT EXISTS property;
--> statement-breakpoint
REVOKE ALL ON SCHEMA property FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA property TO rental_app;

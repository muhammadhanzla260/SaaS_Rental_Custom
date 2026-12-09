-- The app may move a property's fee terms forward (end the old term, change today's) and clear the books lock.
GRANT UPDATE (term, management_bp, fee_mode, fee_flat_minor) ON property.management_agreements TO rental_app;
--> statement-breakpoint
GRANT DELETE ON property.book_locks TO rental_app;

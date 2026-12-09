-- QA 7 Dec 2026 (F-46 / AC-L-01): balances were found by split_part(dim_key, ':', 4) = <lease or property id>.
-- Under row-level security that cannot use an index (split_part is not leakproof), so every lookup
-- scanned the whole balance table: the move-out page took 6-10 s and the rent roll timed out at ~1,750
-- leases. The subject id now sits in its own column (kept in step by Postgres) with an index; text
-- equality is leakproof, so the index is used under RLS.
ALTER TABLE platform.ledger_balances ADD COLUMN subject_id text GENERATED ALWAYS AS (nullif(split_part(dim_key, ':', 4), '')) STORED;
--> statement-breakpoint
CREATE INDEX ledger_balances_subject ON platform.ledger_balances (tenant_id, subject_id) WHERE subject_id IS NOT NULL;

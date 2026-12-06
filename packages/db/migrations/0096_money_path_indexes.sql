-- The money path at scale (QA AC-01, AC-02, AC-04): every payment, bill, late fee and clearing looked up
-- a lease's charges, allocations and receipts by scanning the whole workspace. The only charges index with
-- lease_id is partial (code <> 'returned_fee'), which the planner cannot use for plain lookups.
-- Measured on 1,000 units x 2 years: one lease's charges 639 ms -> 2.5 ms, a payment 810 ms -> 107 ms.
CREATE INDEX IF NOT EXISTS allocations_charge_open ON property.allocations (tenant_id, charge_id) WHERE reversed_at IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS allocations_receipt_open ON property.allocations (tenant_id, receipt_id) WHERE reversed_at IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS receipts_lease ON property.receipts (tenant_id, lease_id, received_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS receipts_received ON property.receipts (tenant_id, received_at DESC, id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS charges_lease_due ON property.charges (tenant_id, lease_id, due_on);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS charges_code_due ON property.charges (tenant_id, code, due_on);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS bank_matches_line ON platform.bank_matches (tenant_id, statement_line_id);

-- C5: part of a deposit applied to what the customer owes (fuel, extra km, damage at return). The money
-- stays with the business: it moves from the deposit liability to the customer's balance, so a later
-- release refunds only what is left. captured = refunded + applied + still held.
ALTER TABLE public.gateway_payments ADD COLUMN applied bigint NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE public.gateway_payments DROP CONSTRAINT gateway_payments_amounts,
  ADD CONSTRAINT gateway_payments_amounts CHECK (amount > 0 AND captured >= 0 AND refunded >= 0 AND applied >= 0 AND captured <= amount AND refunded + applied <= captured);
--> statement-breakpoint
ALTER TABLE public.gateway_payments ADD CONSTRAINT gateway_payments_applied_deposit CHECK (applied = 0 OR purpose = 'deposit');

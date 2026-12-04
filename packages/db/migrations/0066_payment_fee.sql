-- Payment plan, release 2: a card fee the customer pays on top is recorded apart from the order's money.
ALTER TABLE payments ADD COLUMN fee_cents bigint NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE payments ADD CONSTRAINT payments_fee CHECK (fee_cents >= 0);

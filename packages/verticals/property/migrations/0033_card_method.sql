-- Card payments through the rent processor (opt-in per business: the setting stays off by default).
ALTER TABLE property.receipts DROP CONSTRAINT receipts_method_check;
--> statement-breakpoint
ALTER TABLE property.receipts ADD CONSTRAINT receipts_method_check CHECK (method IN ('ach','card','check','money_order','cashiers_check','transfer_in'));

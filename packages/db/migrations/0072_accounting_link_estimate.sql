-- Import from QuickBooks: an open estimate brought in as a quote is linked to it (entity 'estimate'), so running the
-- import again never brings it in twice. The sync never sends estimates; only the allowed list changes.
ALTER TABLE accounting_links DROP CONSTRAINT IF EXISTS accounting_links_entity;
--> statement-breakpoint
ALTER TABLE accounting_links ADD CONSTRAINT accounting_links_entity CHECK (entity IN (
  'customer','item','invoice','payment','refund','account','product','category','credit_memo','sales_receipt','apply_payment','setup','estimate'));

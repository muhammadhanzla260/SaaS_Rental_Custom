-- Configurable property rules and paying owners (data-model sections 2.4 and 4.6, PM0-09 and a slice of
-- PM4-02 and PM4-04). Additive; the widened check on setting_values is safe on the live database.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE public.setting_values DROP CONSTRAINT IF EXISTS setting_values_level;
--> statement-breakpoint
ALTER TABLE public.setting_values ADD CONSTRAINT setting_values_level CHECK (level IN
  ('workspace','branch','property','vehicle_class','vehicle_model','vehicle','channel','rate_plan','corporate','booking'));
--> statement-breakpoint
CREATE FUNCTION platform.aba_valid(p text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p ~ '^[0-9]{9}$' THEN (
    3 * (substr(p,1,1)::int + substr(p,4,1)::int + substr(p,7,1)::int)
    + 7 * (substr(p,2,1)::int + substr(p,5,1)::int + substr(p,8,1)::int)
    + (substr(p,3,1)::int + substr(p,6,1)::int + substr(p,9,1)::int)) % 10 = 0
  ELSE false END
$$;
--> statement-breakpoint
CREATE TABLE platform.party_bank_accounts (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  party_id uuid NOT NULL,
  holder_name text NOT NULL,
  routing_number text NOT NULL CHECK (platform.aba_valid(routing_number)),
  account_number_enc text NOT NULL,
  account_number_hash text NOT NULL,
  account_number_last4 text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('checking','savings')),
  status text NOT NULL DEFAULT 'pending_verification' CHECK (status IN ('pending_verification','active','superseded','rejected')),
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  verified_by text,
  verified_at timestamptz,
  verification_method text CHECK (verification_method IN ('callback_known_number','micro_deposits','bank_letter')),
  verification_note text,
  usable_from timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.customers (tenant_id, id),
  -- A second person, and never less than a day's wait; the workspace setting may ask for longer.
  CHECK (status <> 'active' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND verified_by <> requested_by
         AND verification_method IS NOT NULL AND usable_from IS NOT NULL AND usable_from >= verified_at + interval '24 hours'))
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.party_bank_accounts'::regclass);
--> statement-breakpoint
REVOKE ALL ON platform.party_bank_accounts FROM rental_app;
--> statement-breakpoint
-- The encrypted number is not readable by the app; the payment file will read it through its own function.
GRANT SELECT (tenant_id, id, party_id, holder_name, routing_number, account_number_hash, account_number_last4, account_type, status,
  requested_by, requested_at, verified_by, verified_at, verification_method, verification_note, usable_from) ON platform.party_bank_accounts TO rental_app;
--> statement-breakpoint
GRANT INSERT (tenant_id, party_id, holder_name, routing_number, account_number_enc, account_number_hash, account_number_last4, account_type, requested_by)
  ON platform.party_bank_accounts TO rental_app;
--> statement-breakpoint
GRANT UPDATE (status, verified_by, verified_at, verification_method, verification_note, usable_from) ON platform.party_bank_accounts TO rental_app;
--> statement-breakpoint
CREATE UNIQUE INDEX party_bank_accounts_one_active ON platform.party_bank_accounts (tenant_id, party_id) WHERE status = 'active';
--> statement-breakpoint
CREATE TABLE property.payout_batches (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','prepared','approved','sent','void')),
  total_minor bigint NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  item_count integer NOT NULL DEFAULT 0,
  prepared_by text NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT now(),
  approved_by text,
  approved_at timestamptz,
  sent_by text,
  sent_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (approved_by IS NULL OR approved_by <> prepared_by),
  CHECK (status NOT IN ('approved','sent') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.payout_batches'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON property.payout_batches TO rental_app;
--> statement-breakpoint
GRANT UPDATE (status, total_minor, item_count, approved_by, approved_at, sent_by, sent_at) ON property.payout_batches TO rental_app;
--> statement-breakpoint
CREATE TABLE property.payout_items (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL,
  owner_party_id uuid NOT NULL,
  property_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  method text NOT NULL CHECK (method IN ('bank_transfer','check')),
  bank_account_id uuid,
  journal_entry_id uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, batch_id, owner_party_id, property_id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES property.payout_batches (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_party_id) REFERENCES public.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES property.properties (tenant_id, id),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES platform.party_bank_accounts (tenant_id, id),
  CHECK ((method = 'bank_transfer') = (bank_account_id IS NOT NULL))
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('property.payout_items'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON property.payout_items TO rental_app;
--> statement-breakpoint
GRANT UPDATE (journal_entry_id) ON property.payout_items TO rental_app;
--> statement-breakpoint
-- Items belong to a batch only while it is being put together.
CREATE FUNCTION property.payout_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM property.payout_batches WHERE tenant_id = NEW.tenant_id AND id = NEW.batch_id) <> 'draft' THEN
    RAISE EXCEPTION 'PAYOUT: this batch can no longer be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER payout_items_guard BEFORE INSERT ON property.payout_items FOR EACH ROW EXECUTE FUNCTION property.payout_item_guard();
--> statement-breakpoint
-- Invariants I6 and I10, checked by the database at the moment of approval.
CREATE FUNCTION property.payout_batch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    IF OLD.status <> 'draft' AND (NEW.total_minor, NEW.item_count, NEW.approved_by, NEW.approved_at)
       IS DISTINCT FROM (OLD.total_minor, OLD.item_count, OLD.approved_by, OLD.approved_at) THEN
      RAISE EXCEPTION 'PAYOUT: this batch can no longer be changed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (OLD.status, NEW.status) NOT IN (('draft','prepared'), ('prepared','approved'), ('approved','sent'), ('draft','void'), ('prepared','void')) THEN
    RAISE EXCEPTION 'PAYOUT: a % batch cannot become %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('prepared','approved') AND EXISTS (
       SELECT 1 FROM (SELECT coalesce(sum(amount_minor), 0)::bigint AS total, count(*)::integer AS n
                      FROM property.payout_items WHERE tenant_id = NEW.tenant_id AND batch_id = NEW.id) s
       WHERE s.total <> NEW.total_minor OR s.n <> NEW.item_count) THEN
    RAISE EXCEPTION 'PAYOUT: totals do not match the items' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'approved' THEN
    IF EXISTS (SELECT 1 FROM property.payout_items i JOIN platform.party_bank_accounts b ON b.tenant_id = i.tenant_id AND b.id = i.bank_account_id
               WHERE i.tenant_id = NEW.tenant_id AND i.batch_id = NEW.id
                 AND (b.party_id <> i.owner_party_id OR b.status <> 'active' OR b.usable_from > now())) THEN
      RAISE EXCEPTION 'PAYOUT_ACCOUNT: a bank account is not verified or still in its waiting period' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM property.payout_items i JOIN platform.ledger_exceptions x
               ON x.tenant_id = i.tenant_id AND x.status = 'open' AND x.dim_key LIKE 'p:' || i.owner_party_id || '|%'
               WHERE i.tenant_id = NEW.tenant_id AND i.batch_id = NEW.id) THEN
      RAISE EXCEPTION 'PAYOUT_EXCEPTION: an owner has an unresolved money problem' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER payout_batches_guard BEFORE UPDATE ON property.payout_batches FOR EACH ROW EXECUTE FUNCTION property.payout_batch_guard();

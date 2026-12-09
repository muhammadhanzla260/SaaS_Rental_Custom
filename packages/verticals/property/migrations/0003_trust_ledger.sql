-- PM0-05 (docs/property/data-model.md section 3.1): the shared double-entry ledger, separate from the
-- order ledger of 0050. The app role can read it but writes journal, balances, periods and holds only
-- through the functions of 0073. New tables only; safe on the live database.
CREATE TABLE platform.bank_accounts (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  purpose text NOT NULL CHECK (purpose IN ('trust','operating')),
  institution text NOT NULL,
  title text NOT NULL,
  routing_number text NOT NULL,
  account_number_enc text NOT NULL,
  account_number_last4 text NOT NULL,
  designation_file_id uuid,
  opened_on date NOT NULL,
  closed_on date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  PRIMARY KEY (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.bank_accounts'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON platform.bank_accounts TO rental_app;
--> statement-breakpoint
CREATE TABLE platform.bank_account_signers (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  bank_account_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  valid daterange NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES platform.bank_accounts (tenant_id, id),
  EXCLUDE USING gist (tenant_id WITH =, bank_account_id WITH =, membership_id WITH =, valid WITH &&)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.bank_account_signers'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON platform.bank_account_signers TO rental_app;
--> statement-breakpoint
CREATE TABLE platform.books (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('trust','operating')),
  name text NOT NULL,
  currency char(3) NOT NULL,
  bank_account_id uuid NOT NULL,
  next_entry_no bigint NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bank_account_id),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES platform.bank_accounts (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.books'::regclass);
--> statement-breakpoint
GRANT SELECT ON platform.books TO rental_app;
--> statement-breakpoint
-- The entry counter belongs to the posting function: the app may create a book but never set or move it.
GRANT INSERT (tenant_id, id, kind, name, currency, bank_account_id) ON platform.books TO rental_app;
--> statement-breakpoint
GRANT UPDATE (name, status) ON platform.books TO rental_app;
--> statement-breakpoint
CREATE FUNCTION platform.book_kind_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind <> OLD.kind OR NEW.currency <> OLD.currency THEN
    RAISE EXCEPTION 'A book cannot change its kind or currency' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER books_kind_fixed BEFORE UPDATE ON platform.books FOR EACH ROW EXECUTE FUNCTION platform.book_kind_fixed();
--> statement-breakpoint
CREATE TABLE platform.ledger_accounts (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  book_id uuid NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('asset','liability','equity','income','expense')),
  subledger text NOT NULL CHECK (subledger IN ('none','party','subject','party_subject')),
  party_role text,
  subject_type text,
  client_funds boolean NOT NULL DEFAULT false,
  is_cash boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, book_id, code),
  FOREIGN KEY (tenant_id, book_id) REFERENCES platform.books (tenant_id, id),
  CHECK (subledger IN ('none','subject') OR party_role IS NOT NULL),
  CHECK (subledger IN ('none','party') OR subject_type IS NOT NULL),
  CHECK (NOT client_funds OR type = 'liability'),
  CHECK (NOT is_cash OR type = 'asset')
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.ledger_accounts'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON platform.ledger_accounts TO rental_app;
--> statement-breakpoint
-- What an account is can never be edited afterwards; only its label and whether it is still used.
GRANT UPDATE (name, status) ON platform.ledger_accounts TO rental_app;
--> statement-breakpoint
CREATE FUNCTION platform.ledger_accounts_trust_chart() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.type NOT IN ('asset','liability') AND EXISTS (
    SELECT 1 FROM platform.books b WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.book_id AND b.kind = 'trust') THEN
    RAISE EXCEPTION 'TRUST_CHART: a trust book holds only asset and liability accounts' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER ledger_accounts_trust_chart BEFORE INSERT OR UPDATE ON platform.ledger_accounts
  FOR EACH ROW EXECUTE FUNCTION platform.ledger_accounts_trust_chart();
--> statement-breakpoint
CREATE TABLE platform.ledger_periods (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  book_id uuid NOT NULL,
  period char(7) NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_by text,
  closed_at timestamptz,
  PRIMARY KEY (tenant_id, book_id, period),
  FOREIGN KEY (tenant_id, book_id) REFERENCES platform.books (tenant_id, id),
  CHECK (status = 'open' OR (closed_by IS NOT NULL AND closed_at IS NOT NULL))
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.ledger_periods'::regclass);
--> statement-breakpoint
REVOKE ALL ON platform.ledger_periods FROM rental_app;
--> statement-breakpoint
GRANT SELECT ON platform.ledger_periods TO rental_app;
--> statement-breakpoint
CREATE TABLE platform.journal_entries (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  book_id uuid NOT NULL,
  entry_no bigint NOT NULL,
  effective_on date NOT NULL,
  period char(7) NOT NULL,
  kind text NOT NULL,
  memo text,
  group_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  reverses_entry_id uuid,
  voluntary boolean NOT NULL,
  posted_by text NOT NULL,
  posted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, book_id, entry_no),
  UNIQUE (tenant_id, book_id, idempotency_key),
  UNIQUE (tenant_id, reverses_entry_id),
  FOREIGN KEY (tenant_id, book_id) REFERENCES platform.books (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_entry_id) REFERENCES platform.journal_entries (tenant_id, id),
  FOREIGN KEY (tenant_id, book_id, period) REFERENCES platform.ledger_periods (tenant_id, book_id, period)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.journal_entries'::regclass);
--> statement-breakpoint
GRANT SELECT ON platform.journal_entries TO rental_app;
--> statement-breakpoint
CREATE INDEX journal_entries_effective ON platform.journal_entries (tenant_id, book_id, effective_on);
--> statement-breakpoint
CREATE TABLE platform.journal_lines (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  entry_id uuid NOT NULL,
  line_no smallint NOT NULL,
  account_id uuid NOT NULL,
  debit_minor bigint NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor bigint NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  party_id uuid,
  subject_type text,
  subject_id uuid,
  dim_key text NOT NULL,
  memo text,
  PRIMARY KEY (tenant_id, entry_id, line_no),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES platform.journal_entries (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES platform.ledger_accounts (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.customers (tenant_id, id),
  CHECK ((debit_minor = 0) <> (credit_minor = 0)),
  CHECK ((subject_type IS NULL) = (subject_id IS NULL))
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.journal_lines'::regclass);
--> statement-breakpoint
GRANT SELECT ON platform.journal_lines TO rental_app;
--> statement-breakpoint
CREATE INDEX journal_lines_account ON platform.journal_lines (tenant_id, account_id, dim_key);
--> statement-breakpoint
CREATE FUNCTION platform.journal_lines_dimensions() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a platform.ledger_accounts;
BEGIN
  SELECT * INTO a FROM platform.ledger_accounts WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id;
  IF (a.subledger IN ('party','party_subject')) <> (NEW.party_id IS NOT NULL)
     OR (a.subledger IN ('subject','party_subject')) <> (NEW.subject_id IS NOT NULL)
     OR (NEW.subject_id IS NOT NULL AND NEW.subject_type <> a.subject_type) THEN
    RAISE EXCEPTION 'DIMENSIONS: line does not match the sub-ledger of account %', a.code USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.party_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM platform.party_roles r WHERE r.tenant_id = NEW.tenant_id AND r.party_id = NEW.party_id AND r.role = a.party_role) THEN
    RAISE EXCEPTION 'DIMENSIONS: account % needs a party with the role %', a.code, a.party_role USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_lines_dimensions BEFORE INSERT ON platform.journal_lines
  FOR EACH ROW EXECUTE FUNCTION platform.journal_lines_dimensions();
--> statement-breakpoint
CREATE FUNCTION platform.journal_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_entry uuid; v_d numeric; v_c numeric; v_n integer;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN v_entry := NEW.id; ELSE v_entry := NEW.entry_id; END IF;
  SELECT coalesce(sum(debit_minor), 0), coalesce(sum(credit_minor), 0), count(*) INTO v_d, v_c, v_n
    FROM platform.journal_lines WHERE tenant_id = NEW.tenant_id AND entry_id = v_entry;
  IF v_n < 2 OR v_d <> v_c THEN
    RAISE EXCEPTION 'UNBALANCED: entry needs two or more lines with equal debits and credits' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_entries_balanced AFTER INSERT ON platform.journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION platform.journal_entry_balanced();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_lines_balanced AFTER INSERT ON platform.journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION platform.journal_entry_balanced();
--> statement-breakpoint
CREATE FUNCTION platform.journal_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Depth > 1: the cascade of a workspace purge (tenants ON DELETE CASCADE), as for issued documents.
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'IMMUTABLE: journal rows never change; post a reversing entry' USING ERRCODE = 'check_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_immutable BEFORE UPDATE OR DELETE ON platform.journal_entries
  FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
CREATE TRIGGER journal_lines_immutable BEFORE UPDATE OR DELETE ON platform.journal_lines
  FOR EACH ROW EXECUTE FUNCTION platform.journal_immutable();
--> statement-breakpoint
CREATE TABLE platform.ledger_balances (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  book_id uuid NOT NULL,
  account_id uuid NOT NULL,
  dim_key text NOT NULL,
  balance_minor bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, book_id, account_id, dim_key),
  FOREIGN KEY (tenant_id, account_id) REFERENCES platform.ledger_accounts (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.ledger_balances'::regclass);
--> statement-breakpoint
GRANT SELECT ON platform.ledger_balances TO rental_app;
--> statement-breakpoint
CREATE TABLE platform.fund_holds (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  book_id uuid NOT NULL,
  account_id uuid NOT NULL,
  dim_key text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  reason text NOT NULL CHECK (reason IN ('uncleared_receipt','dispute','manual')),
  source_entry_id uuid NOT NULL,
  release_at timestamptz NOT NULL,
  released_at timestamptz,
  released_reason text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES platform.ledger_accounts (tenant_id, id),
  FOREIGN KEY (tenant_id, source_entry_id) REFERENCES platform.journal_entries (tenant_id, id)
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.fund_holds'::regclass);
--> statement-breakpoint
GRANT SELECT ON platform.fund_holds TO rental_app;
--> statement-breakpoint
CREATE INDEX fund_holds_active ON platform.fund_holds (tenant_id, book_id, account_id, dim_key) WHERE released_at IS NULL;
--> statement-breakpoint
-- Resolving an exception is a licensed action; its function arrives with member licences (PM0-03).
CREATE TABLE platform.ledger_exceptions (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  book_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('negative_client_balance','reconciliation_difference','aged_suspense','late_deposit','return_after_payout')),
  account_id uuid,
  dim_key text,
  amount_minor bigint NOT NULL,
  source_entry_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  resolved_by text,
  resolved_license_id uuid,
  resolution text,
  resolution_entry_id uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, book_id) REFERENCES platform.books (tenant_id, id),
  CHECK (status = 'open' OR (resolved_by IS NOT NULL AND resolution IS NOT NULL))
);
--> statement-breakpoint
SELECT app_enable_tenant_rls('platform.ledger_exceptions'::regclass);
--> statement-breakpoint
GRANT SELECT ON platform.ledger_exceptions TO rental_app;

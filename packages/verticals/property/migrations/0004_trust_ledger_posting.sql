-- PM0-06 and PM0-07 (data-model section 3.2): the only way money is written to the ledger. The public
-- functions run as the owner (which bypasses row-level security), so every statement filters by the
-- tenant itself.
CREATE FUNCTION platform.require_tenant() RETURNS uuid LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v uuid := public.app_current_tenant();
BEGIN
  IF v IS NULL THEN RAISE EXCEPTION 'NO_TENANT: no workspace set' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN v;
END $$;
--> statement-breakpoint
CREATE FUNCTION platform.dim_key(p_party uuid, p_type text, p_subject uuid) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(nullif(concat_ws('|', 'p:' || p_party::text, 's:' || p_type || ':' || p_subject::text), ''), '-')
$$;
--> statement-breakpoint
CREATE FUNCTION platform.lock_dim(p_tenant uuid, p_book uuid, p_account uuid, p_dim text) RETURNS void LANGUAGE sql AS $$
  SELECT pg_advisory_xact_lock(hashtextextended(p_tenant::text || '/' || p_book::text || '/' || p_account::text || '/' || p_dim, 0))
$$;
--> statement-breakpoint
CREATE FUNCTION platform.held(p_tenant uuid, p_book uuid, p_account uuid, p_dim text) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(amount_minor), 0)::bigint FROM platform.fund_holds
  WHERE tenant_id = p_tenant AND book_id = p_book AND account_id = p_account AND dim_key = p_dim AND released_at IS NULL
$$;
--> statement-breakpoint
CREATE FUNCTION platform.post_entries(p_entries jsonb) RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := platform.require_tenant();
  v_group uuid := gen_random_uuid();
  v_ids uuid[] := '{}';
  e jsonb; l jsonb; h jsonb; r record;
  v_book platform.books; v_acct platform.ledger_accounts;
  v_id uuid; v_no bigint; v_key text; v_kind text; v_on date; v_period char(7); v_status text;
  v_voluntary boolean; v_d bigint; v_c bigint; v_sum_d numeric; v_sum_c numeric; v_line integer; v_bal bigint; v_dim text;
BEGIN
  IF p_entries IS NULL OR jsonb_typeof(p_entries) <> 'array' OR jsonb_array_length(p_entries) = 0 THEN
    RAISE EXCEPTION 'INVALID: no entries' USING ERRCODE = 'check_violation';
  END IF;

  -- Every lock the batch needs is taken first and in one order (balances, then books), so two
  -- postings can never deadlock each other.
  FOR r IN
    SELECT DISTINCT (x.e->>'bookId')::uuid AS book_id, (y.l->>'accountId')::uuid AS account_id,
           platform.dim_key((y.l->>'partyId')::uuid, y.l->>'subjectType', (y.l->>'subjectId')::uuid) AS dim
    FROM jsonb_array_elements(p_entries) x(e), jsonb_array_elements(x.e->'lines') y(l)
    ORDER BY 1, 2, 3
  LOOP
    PERFORM platform.lock_dim(v_tenant, r.book_id, r.account_id, r.dim);
  END LOOP;
  PERFORM 1 FROM platform.books b
    WHERE b.tenant_id = v_tenant AND b.id IN (SELECT (x->>'bookId')::uuid FROM jsonb_array_elements(p_entries) x)
    ORDER BY b.id FOR UPDATE;

  FOR e IN SELECT * FROM jsonb_array_elements(p_entries) LOOP
    SELECT * INTO v_book FROM platform.books WHERE tenant_id = v_tenant AND id = (e->>'bookId')::uuid AND status = 'active';
    IF NOT FOUND THEN RAISE EXCEPTION 'BOOK: unknown or closed book' USING ERRCODE = 'check_violation'; END IF;
    v_key := e->>'idempotencyKey';
    v_kind := e->>'kind';
    IF coalesce(v_key, '') = '' OR coalesce(v_kind, '') = '' OR coalesce(e->>'postedBy', '') = '' THEN
      RAISE EXCEPTION 'INVALID: kind, idempotencyKey and postedBy are required' USING ERRCODE = 'check_violation';
    END IF;

    SELECT id INTO v_id FROM platform.journal_entries WHERE tenant_id = v_tenant AND book_id = v_book.id AND idempotency_key = v_key;
    IF FOUND THEN v_ids := v_ids || v_id; CONTINUE; END IF;

    v_voluntary := coalesce((e->>'voluntary')::boolean, true);
    -- Only money that moves without anyone choosing it may take a client below zero.
    IF NOT v_voluntary AND v_kind NOT IN ('return', 'bank_fee', 'reversal') THEN
      RAISE EXCEPTION 'INVALID: a % entry cannot be involuntary', v_kind USING ERRCODE = 'check_violation';
    END IF;

    v_on := (e->>'effectiveOn')::date;
    v_period := to_char(v_on, 'YYYY-MM');
    IF v_period IN (to_char(current_date, 'YYYY-MM'), to_char(current_date + interval '1 month', 'YYYY-MM'))
       OR v_kind = 'opening_balance' THEN
      INSERT INTO platform.ledger_periods (tenant_id, book_id, period) VALUES (v_tenant, v_book.id, v_period) ON CONFLICT DO NOTHING;
    END IF;
    SELECT status INTO v_status FROM platform.ledger_periods WHERE tenant_id = v_tenant AND book_id = v_book.id AND period = v_period;
    IF v_status IS DISTINCT FROM 'open' THEN
      RAISE EXCEPTION 'PERIOD_CLOSED: % does not take postings', v_period USING ERRCODE = 'check_violation';
    END IF;

    IF jsonb_typeof(e->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(e->'lines') < 2 THEN
      RAISE EXCEPTION 'UNBALANCED: an entry needs two or more lines' USING ERRCODE = 'check_violation';
    END IF;
    v_sum_d := 0; v_sum_c := 0;
    FOR l IN SELECT * FROM jsonb_array_elements(e->'lines') LOOP
      v_d := coalesce((l->>'debit')::bigint, 0);
      v_c := coalesce((l->>'credit')::bigint, 0);
      IF v_d < 0 OR v_c < 0 OR (v_d = 0) = (v_c = 0) THEN
        RAISE EXCEPTION 'INVALID: each line has exactly one positive side' USING ERRCODE = 'check_violation';
      END IF;
      PERFORM 1 FROM platform.ledger_accounts
        WHERE tenant_id = v_tenant AND book_id = v_book.id AND id = (l->>'accountId')::uuid AND status = 'active';
      IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT: not an active account of this book' USING ERRCODE = 'check_violation'; END IF;
      v_sum_d := v_sum_d + v_d; v_sum_c := v_sum_c + v_c;
    END LOOP;
    IF v_sum_d <> v_sum_c THEN RAISE EXCEPTION 'UNBALANCED: debits and credits differ' USING ERRCODE = 'check_violation'; END IF;

    UPDATE platform.books SET next_entry_no = next_entry_no + 1 WHERE tenant_id = v_tenant AND id = v_book.id
      RETURNING next_entry_no - 1 INTO v_no;
    INSERT INTO platform.journal_entries (tenant_id, book_id, entry_no, effective_on, period, kind, memo, group_id, idempotency_key, reverses_entry_id, voluntary, posted_by)
      VALUES (v_tenant, v_book.id, v_no, v_on, v_period, v_kind, e->>'memo', v_group, v_key, (e->>'reversesEntryId')::uuid, v_voluntary, e->>'postedBy')
      RETURNING id INTO v_id;

    v_line := 0;
    FOR l IN SELECT * FROM jsonb_array_elements(e->'lines') LOOP
      v_line := v_line + 1;
      v_d := coalesce((l->>'debit')::bigint, 0);
      v_c := coalesce((l->>'credit')::bigint, 0);
      v_dim := platform.dim_key((l->>'partyId')::uuid, l->>'subjectType', (l->>'subjectId')::uuid);
      INSERT INTO platform.journal_lines (tenant_id, entry_id, line_no, account_id, debit_minor, credit_minor, party_id, subject_type, subject_id, dim_key, memo)
        VALUES (v_tenant, v_id, v_line, (l->>'accountId')::uuid, v_d, v_c, (l->>'partyId')::uuid, l->>'subjectType', (l->>'subjectId')::uuid, v_dim, l->>'memo');
      SELECT * INTO v_acct FROM platform.ledger_accounts WHERE tenant_id = v_tenant AND id = (l->>'accountId')::uuid;
      INSERT INTO platform.ledger_balances AS b (tenant_id, book_id, account_id, dim_key, balance_minor)
        VALUES (v_tenant, v_book.id, v_acct.id, v_dim, CASE WHEN v_acct.type IN ('asset', 'expense') THEN v_d - v_c ELSE v_c - v_d END)
        ON CONFLICT (tenant_id, book_id, account_id, dim_key)
        DO UPDATE SET balance_minor = b.balance_minor + excluded.balance_minor, updated_at = now();
    END LOOP;

    -- Client money and trust cash, looked at per balance after the whole entry. Only a balance this
    -- entry lowered can be refused: money coming in to repair a shortage must always be accepted.
    FOR r IN
      SELECT a.id AS account_id, a.client_funds, j.dim_key,
             sum(CASE WHEN a.type = 'asset' THEN j.debit_minor - j.credit_minor ELSE j.credit_minor - j.debit_minor END)::bigint AS delta
      FROM platform.journal_lines j
      JOIN platform.ledger_accounts a ON a.tenant_id = j.tenant_id AND a.id = j.account_id
      WHERE j.tenant_id = v_tenant AND j.entry_id = v_id AND (a.client_funds OR (a.is_cash AND v_book.kind = 'trust'))
      GROUP BY a.id, a.client_funds, j.dim_key
    LOOP
      CONTINUE WHEN r.delta >= 0;
      SELECT balance_minor INTO v_bal FROM platform.ledger_balances
        WHERE tenant_id = v_tenant AND book_id = v_book.id AND account_id = r.account_id AND dim_key = r.dim_key;
      IF v_voluntary THEN
        IF v_bal - platform.held(v_tenant, v_book.id, r.account_id, r.dim_key) < 0 THEN
          RAISE EXCEPTION 'INSUFFICIENT_CLIENT_FUNDS: %', r.dim_key USING ERRCODE = 'check_violation';
        END IF;
      ELSIF r.client_funds AND v_bal < 0 THEN
        INSERT INTO platform.ledger_exceptions (tenant_id, book_id, kind, account_id, dim_key, amount_minor, source_entry_id)
          VALUES (v_tenant, v_book.id, 'negative_client_balance', r.account_id, r.dim_key, -v_bal, v_id);
      END IF;
    END LOOP;

    FOR h IN SELECT * FROM jsonb_array_elements(coalesce(e->'holds', '[]'::jsonb)) LOOP
      v_dim := platform.dim_key((h->>'partyId')::uuid, h->>'subjectType', (h->>'subjectId')::uuid);
      -- A hold sits on money this entry moved.
      PERFORM 1 FROM platform.journal_lines WHERE tenant_id = v_tenant AND entry_id = v_id AND account_id = (h->>'accountId')::uuid AND dim_key = v_dim;
      IF NOT FOUND THEN RAISE EXCEPTION 'INVALID: a hold must match a line of its entry' USING ERRCODE = 'check_violation'; END IF;
      INSERT INTO platform.fund_holds (tenant_id, book_id, account_id, dim_key, amount_minor, reason, source_entry_id, release_at)
        VALUES (v_tenant, v_book.id, (h->>'accountId')::uuid, v_dim, (h->>'amountMinor')::bigint, h->>'reason', v_id, (h->>'releaseAt')::timestamptz);
    END LOOP;

    INSERT INTO public.outbox_events (tenant_id, id, name, key, payload, actor, occurred_at)
      VALUES (v_tenant, gen_random_uuid(), 'ledger.EntryPosted.v1', v_id::text,
              jsonb_build_object('entryId', v_id, 'bookId', v_book.id, 'entryNo', v_no, 'kind', v_kind, 'groupId', v_group),
              jsonb_build_object('kind', 'system', 'id', null), now());
    v_ids := v_ids || v_id;
  END LOOP;
  RETURN v_ids;
END $$;
--> statement-breakpoint
CREATE FUNCTION platform.reverse_entry(p_entry uuid, p_reason text, p_key text, p_posted_by text, p_voluntary boolean DEFAULT true)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := platform.require_tenant();
  v platform.journal_entries; v_lines jsonb; v_existing uuid; r record;
BEGIN
  SELECT * INTO v FROM platform.journal_entries WHERE tenant_id = v_tenant AND id = p_entry;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: no such entry' USING ERRCODE = 'check_violation'; END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'INVALID: a reversal needs a reason' USING ERRCODE = 'check_violation'; END IF;
  SELECT id INTO v_existing FROM platform.journal_entries WHERE tenant_id = v_tenant AND book_id = v.book_id AND idempotency_key = p_key;
  IF FOUND THEN RETURN v_existing; END IF;
  FOR r IN SELECT DISTINCT account_id, dim_key FROM platform.journal_lines WHERE tenant_id = v_tenant AND entry_id = p_entry ORDER BY 1, 2 LOOP
    PERFORM platform.lock_dim(v_tenant, v.book_id, r.account_id, r.dim_key);
  END LOOP;
  -- Money that is being taken back is no longer waiting to clear.
  UPDATE platform.fund_holds SET released_at = now(), released_reason = 'reversed'
    WHERE tenant_id = v_tenant AND source_entry_id = p_entry AND released_at IS NULL;
  SELECT jsonb_agg(jsonb_build_object('accountId', account_id, 'debit', credit_minor, 'credit', debit_minor,
                   'partyId', party_id, 'subjectType', subject_type, 'subjectId', subject_id) ORDER BY line_no)
    INTO v_lines FROM platform.journal_lines WHERE tenant_id = v_tenant AND entry_id = p_entry;
  RETURN (platform.post_entries(jsonb_build_array(jsonb_build_object(
    'bookId', v.book_id, 'effectiveOn', current_date, 'kind', 'reversal', 'memo', p_reason, 'idempotencyKey', p_key,
    'postedBy', p_posted_by, 'voluntary', p_voluntary, 'reversesEntryId', p_entry, 'lines', v_lines))))[1];
END $$;
--> statement-breakpoint
CREATE FUNCTION platform.release_hold(p_hold uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid := platform.require_tenant(); h platform.fund_holds;
BEGIN
  SELECT * INTO h FROM platform.fund_holds WHERE tenant_id = v_tenant AND id = p_hold;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: no such hold' USING ERRCODE = 'check_violation'; END IF;
  PERFORM platform.lock_dim(v_tenant, h.book_id, h.account_id, h.dim_key);
  UPDATE platform.fund_holds SET released_at = now(), released_reason = p_reason
    WHERE tenant_id = v_tenant AND id = p_hold AND released_at IS NULL;
END $$;
--> statement-breakpoint
-- A trust period closes only after an approved reconciliation. The reconciliation tables arrive with
-- PM0-08, which replaces this function; until then a trust period cannot be closed at all.
CREATE FUNCTION platform.close_period(p_book uuid, p_period text, p_closed_by text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid := platform.require_tenant(); b platform.books;
BEGIN
  SELECT * INTO b FROM platform.books WHERE tenant_id = v_tenant AND id = p_book FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOK: unknown book' USING ERRCODE = 'check_violation'; END IF;
  IF b.kind = 'trust' THEN
    RAISE EXCEPTION 'NOT_RECONCILED: a trust period needs an approved reconciliation' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE platform.ledger_periods SET status = 'closed', closed_by = p_closed_by, closed_at = now()
    WHERE tenant_id = v_tenant AND book_id = p_book AND period = p_period AND status = 'open';
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: no open period %', p_period USING ERRCODE = 'check_violation'; END IF;
END $$;
--> statement-breakpoint
-- PM0-07: recompute balances from the lines, check every entry, and for a trust book check that assets
-- equal liabilities. Returns the number of problems and records each one once.
CREATE FUNCTION platform.verify_ledger(p_book uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := platform.require_tenant(); b platform.books; r record; v_n integer := 0; v_diff bigint;
BEGIN
  SELECT * INTO b FROM platform.books WHERE tenant_id = v_tenant AND id = p_book FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOK: unknown book' USING ERRCODE = 'check_violation'; END IF;
  FOR r IN
    WITH calc AS (
      SELECT j.account_id, j.dim_key,
             sum(CASE WHEN a.type IN ('asset', 'expense') THEN j.debit_minor - j.credit_minor ELSE j.credit_minor - j.debit_minor END)::bigint AS total
      FROM platform.journal_lines j
      JOIN platform.journal_entries e ON e.tenant_id = j.tenant_id AND e.id = j.entry_id
      JOIN platform.ledger_accounts a ON a.tenant_id = j.tenant_id AND a.id = j.account_id
      WHERE j.tenant_id = v_tenant AND e.book_id = p_book
      GROUP BY 1, 2),
    stored AS (SELECT account_id, dim_key, balance_minor FROM platform.ledger_balances WHERE tenant_id = v_tenant AND book_id = p_book)
    SELECT coalesce(c.account_id, s.account_id) AS account_id, coalesce(c.dim_key, s.dim_key) AS dim_key,
           coalesce(s.balance_minor, 0) - coalesce(c.total, 0) AS diff
    FROM calc c FULL JOIN stored s ON s.account_id = c.account_id AND s.dim_key = c.dim_key
    WHERE coalesce(s.balance_minor, 0) <> coalesce(c.total, 0)
  LOOP
    v_n := v_n + 1;
    INSERT INTO platform.ledger_exceptions (tenant_id, book_id, kind, account_id, dim_key, amount_minor)
      SELECT v_tenant, p_book, 'reconciliation_difference', r.account_id, r.dim_key, r.diff
      WHERE NOT EXISTS (SELECT 1 FROM platform.ledger_exceptions x WHERE x.tenant_id = v_tenant AND x.book_id = p_book
        AND x.kind = 'reconciliation_difference' AND x.status = 'open' AND x.dim_key = r.dim_key AND x.account_id = r.account_id);
  END LOOP;
  SELECT count(*) INTO v_diff FROM (
    SELECT e.id FROM platform.journal_entries e JOIN platform.journal_lines j ON j.tenant_id = e.tenant_id AND j.entry_id = e.id
    WHERE e.tenant_id = v_tenant AND e.book_id = p_book
    GROUP BY e.id HAVING sum(j.debit_minor) <> sum(j.credit_minor)) bad;
  IF v_diff > 0 THEN
    v_n := v_n + 1;
    INSERT INTO platform.ledger_exceptions (tenant_id, book_id, kind, dim_key, amount_minor)
      SELECT v_tenant, p_book, 'reconciliation_difference', 'unbalanced-entries', v_diff
      WHERE NOT EXISTS (SELECT 1 FROM platform.ledger_exceptions x WHERE x.tenant_id = v_tenant AND x.book_id = p_book AND x.status = 'open' AND x.dim_key = 'unbalanced-entries');
  END IF;
  IF b.kind = 'trust' THEN
    SELECT coalesce(sum(CASE WHEN a.type = 'asset' THEN s.balance_minor ELSE -s.balance_minor END), 0) INTO v_diff
      FROM platform.ledger_balances s JOIN platform.ledger_accounts a ON a.tenant_id = s.tenant_id AND a.id = s.account_id
      WHERE s.tenant_id = v_tenant AND s.book_id = p_book;
    IF v_diff <> 0 THEN
      v_n := v_n + 1;
      INSERT INTO platform.ledger_exceptions (tenant_id, book_id, kind, dim_key, amount_minor)
        SELECT v_tenant, p_book, 'reconciliation_difference', 'trust-identity', v_diff
        WHERE NOT EXISTS (SELECT 1 FROM platform.ledger_exceptions x WHERE x.tenant_id = v_tenant AND x.book_id = p_book AND x.status = 'open' AND x.dim_key = 'trust-identity');
    END IF;
  END IF;
  RETURN v_n;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION platform.post_entries(jsonb), platform.reverse_entry(uuid, text, text, text, boolean),
  platform.release_hold(uuid, text), platform.close_period(uuid, text, text), platform.verify_ledger(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION platform.post_entries(jsonb), platform.reverse_entry(uuid, text, text, text, boolean),
  platform.release_hold(uuid, text), platform.close_period(uuid, text, text), platform.verify_ledger(uuid) TO rental_app;

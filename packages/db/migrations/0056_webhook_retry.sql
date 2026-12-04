-- QA JG-03: a gateway webhook stored but not processed (the processing failed) was answered
-- "already processed" on the gateway's retry and lost. Now a retry re-claims an unprocessed event.
-- claimed_at is a short lease so parallel deliveries of the same event do not all process it at once.
ALTER TABLE webhook_events ADD COLUMN claimed_at timestamptz NOT NULL DEFAULT now();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_webhook_record(p_provider text, p_event_id text, p_payload jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO webhook_events (provider, event_id, payload) VALUES (p_provider, p_event_id, p_payload)
    ON CONFLICT (provider, event_id) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN
    RETURN true;
  END IF;
  -- Seen before: process again only if it never finished and nobody claimed it in the last minute.
  UPDATE webhook_events SET claimed_at = now()
    WHERE provider = p_provider AND event_id = p_event_id
      AND processed_at IS NULL AND claimed_at < now() - interval '60 seconds'
    RETURNING id INTO v_id;
  RETURN v_id IS NOT NULL;
END $$;
--> statement-breakpoint
-- Processing failed: give the claim back so the gateway's next retry processes it straight away.
CREATE OR REPLACE FUNCTION app_webhook_release(p_provider text, p_event_id text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE webhook_events SET claimed_at = 'epoch'
  WHERE provider = p_provider AND event_id = p_event_id AND processed_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_webhook_release(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_webhook_release(text, text) TO rental_app;

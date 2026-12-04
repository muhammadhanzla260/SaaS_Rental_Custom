-- QA JG-14: the definer functions behind gateway webhooks were callable with any reference.
--  * app_payment_tenant answers only for a reference that arrived in a webhook event recorded in the
--    last 10 minutes (events are recorded only after their signature is checked), so it cannot be used
--    to look up which workspace owns an arbitrary gateway reference.
--  * app_webhook_mark only completes an event that is not processed yet (no rewriting history).
CREATE OR REPLACE FUNCTION app_payment_tenant(p_gateway text, p_ref text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT gp.tenant_id FROM gateway_payments gp
  WHERE gp.gateway = p_gateway AND gp.gateway_ref = p_ref
    AND EXISTS (SELECT 1 FROM webhook_events w WHERE w.provider = p_gateway AND w.payload->>'gatewayRef' = p_ref AND greatest(w.received_at, w.claimed_at) > now() - interval '10 minutes')
  LIMIT 1;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_webhook_mark(p_provider text, p_event_id text, p_tenant uuid, p_result text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE webhook_events SET tenant_id = p_tenant, processed_at = now(), result = left(p_result, 500)
  WHERE provider = p_provider AND event_id = p_event_id AND processed_at IS NULL;
$$;

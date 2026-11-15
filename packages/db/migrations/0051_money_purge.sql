-- C3 follow-up: a workspace purge (tenant delete) must cascade through money tables.
-- Order references become NO ACTION (checked at statement end, after the cascade), and the
-- issued-documents guard allows a delete only as part of that cascade, never directly.
ALTER TABLE public.gateway_payments DROP CONSTRAINT gateway_payments_tenant_id_order_id_fkey,
  ADD CONSTRAINT gateway_payments_tenant_id_order_id_fkey FOREIGN KEY (tenant_id, order_id) REFERENCES public.orders (tenant_id, id);
--> statement-breakpoint
ALTER TABLE public.gateway_refunds DROP CONSTRAINT gateway_refunds_tenant_id_payment_id_fkey,
  ADD CONSTRAINT gateway_refunds_tenant_id_payment_id_fkey FOREIGN KEY (tenant_id, payment_id) REFERENCES public.gateway_payments (tenant_id, id);
--> statement-breakpoint
ALTER TABLE public.issued_documents DROP CONSTRAINT issued_documents_tenant_id_order_id_fkey,
  ADD CONSTRAINT issued_documents_tenant_id_order_id_fkey FOREIGN KEY (tenant_id, order_id) REFERENCES public.orders (tenant_id, id);
--> statement-breakpoint
ALTER TABLE public.issued_documents DROP CONSTRAINT issued_documents_tenant_id_corrects_id_fkey,
  ADD CONSTRAINT issued_documents_tenant_id_corrects_id_fkey FOREIGN KEY (tenant_id, corrects_id) REFERENCES public.issued_documents (tenant_id, id);
--> statement-breakpoint
ALTER TABLE public.issued_documents DROP CONSTRAINT issued_documents_tenant_id_payment_id_fkey,
  ADD CONSTRAINT issued_documents_tenant_id_payment_id_fkey FOREIGN KEY (tenant_id, payment_id) REFERENCES public.gateway_payments (tenant_id, id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.app_issued_documents_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Depth > 1: this delete is the cascade of a workspace purge (tenants ON DELETE CASCADE).
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Issued documents cannot be changed or deleted; issue a credit note instead' USING ERRCODE = 'check_violation';
END $$;

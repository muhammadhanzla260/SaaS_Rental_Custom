-- People and organizations a property workspace deals with (owners, tenants, applicants, vendors):
-- the same columns as the events app's customers table, so the shared person code works on both.
-- Property-only columns and roles are added by the next migrations.
CREATE TABLE public.customers (
  "tenant_id" uuid NOT NULL,
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "kind" text DEFAULT 'individual'::text NOT NULL,
  "first_name" text,
  "last_name" text,
  "company_name" text,
  "display_name" text GENERATED ALWAYS AS (COALESCE(NULLIF(TRIM(BOTH FROM ((COALESCE(first_name, ''::text) || ' '::text) || COALESCE(last_name, ''::text))), ''::text), company_name, 'Unnamed'::text)) STORED,
  "email" citext,
  "phone" text,
  "phone_secondary" text,
  "line1" text,
  "line2" text,
  "city" text,
  "region" text,
  "postal_code" text,
  "country" text DEFAULT 'US'::text NOT NULL,
  "lat" double precision,
  "lng" double precision,
  "source" text,
  "notes" text,
  "tags" text[] DEFAULT '{}'::text[] NOT NULL,
  "sms_opt_in" boolean DEFAULT true NOT NULL,
  "tax_exempt" boolean DEFAULT false NOT NULL,
  "external_refs" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "referred_by_customer_id" uuid,
  "marketing_opt_in" boolean DEFAULT false NOT NULL,
  CONSTRAINT "customers_kind" CHECK ((kind = ANY (ARRAY['individual'::text, 'organization'::text]))),
  CONSTRAINT "customers_tenant_id_id_pk" PRIMARY KEY (tenant_id, id),
  CONSTRAINT "customers_tenant_id_tenants_id_fk" FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX customers_email_idx ON public.customers USING btree (tenant_id, email);
--> statement-breakpoint
CREATE INDEX customers_phone_idx ON public.customers USING btree (tenant_id, phone);
--> statement-breakpoint
SELECT app_enable_tenant_rls('public.customers'::regclass);
--> statement-breakpoint
GRANT DELETE, INSERT, SELECT, UPDATE ON public.customers TO rental_app;

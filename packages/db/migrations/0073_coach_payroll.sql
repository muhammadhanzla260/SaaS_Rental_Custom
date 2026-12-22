-- Coach payroll (MGM, 22 Dec 2026): pay rates, shifts, clock events, approved periods, paired phones.
CREATE TABLE "payroll_pay_rates" (
	"tenant_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"pay_type" text NOT NULL,
	"rate_cents" integer NOT NULL,
	"overtime_exempt" boolean DEFAULT false NOT NULL,
	"effective_from" date NOT NULL,
	"note" text,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by_user_id" text,
	"end_reason" text,
	"replaced_by_id" uuid,
	CONSTRAINT "payroll_pay_rates_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "payroll_pay_rates_type" CHECK ("payroll_pay_rates"."pay_type" in ('hourly','per_event','daily','salary')),
	CONSTRAINT "payroll_pay_rates_rate" CHECK ("payroll_pay_rates"."rate_cents" >= 0),
	CONSTRAINT "payroll_pay_rates_end" CHECK (("payroll_pay_rates"."ended_at" is null) = ("payroll_pay_rates"."end_reason" is null) and ("payroll_pay_rates"."end_reason" is null or "payroll_pay_rates"."end_reason" in ('replaced','removed')))
);
--> statement-breakpoint
ALTER TABLE "payroll_pay_rates" ADD CONSTRAINT "payroll_pay_rates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_pay_rates" ADD CONSTRAINT "payroll_pay_rates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_pay_rates_one_per_day" ON "payroll_pay_rates" USING btree ("tenant_id","user_id","effective_from") WHERE "payroll_pay_rates"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "payroll_pay_rates_user_idx" ON "payroll_pay_rates" USING btree ("tenant_id","user_id","created_at");--> statement-breakpoint
SELECT app_enable_tenant_rls('payroll_pay_rates'::regclass);
--> statement-breakpoint
CREATE TABLE "time_shifts" (
	"tenant_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"location_id" uuid,
	"work_date" date NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"start_source" text NOT NULL,
	"end_source" text,
	"start_lat" double precision,
	"start_lng" double precision,
	"start_accuracy_m" integer,
	"start_distance_m" integer,
	"end_lat" double precision,
	"end_lng" double precision,
	"end_accuracy_m" integer,
	"end_distance_m" integer,
	"returned_at" timestamp with time zone,
	"scheduled" boolean DEFAULT true NOT NULL,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"note" text,
	"approved_by_user_id" text,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "time_shifts_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "time_shifts_status" CHECK ("time_shifts"."status" in ('open','closed','approved')),
	CONSTRAINT "time_shifts_start_source" CHECK ("time_shifts"."start_source" in ('geofence','switch','manager')),
	CONSTRAINT "time_shifts_end_source" CHECK ("time_shifts"."end_source" is null or "time_shifts"."end_source" in ('geofence','switch','manager','auto_limit')),
	CONSTRAINT "time_shifts_open" CHECK (("time_shifts"."status" = 'open') = ("time_shifts"."ended_at" is null)),
	CONSTRAINT "time_shifts_order" CHECK ("time_shifts"."ended_at" is null or "time_shifts"."ended_at" >= "time_shifts"."started_at")
);
--> statement-breakpoint
ALTER TABLE "time_shifts" ADD CONSTRAINT "time_shifts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_shifts" ADD CONSTRAINT "time_shifts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_shifts" ADD CONSTRAINT "time_shifts_tenant_id_location_id_locations_tenant_id_id_fk" FOREIGN KEY ("tenant_id","location_id") REFERENCES "public"."locations"("tenant_id","id") ON DELETE SET NULL ("location_id") ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "time_shifts_one_open" ON "time_shifts" USING btree ("tenant_id","user_id") WHERE "time_shifts"."status" = 'open';--> statement-breakpoint
CREATE INDEX "time_shifts_user_date_idx" ON "time_shifts" USING btree ("tenant_id","user_id","work_date");--> statement-breakpoint
CREATE INDEX "time_shifts_date_idx" ON "time_shifts" USING btree ("tenant_id","work_date");--> statement-breakpoint
SELECT app_enable_tenant_rls('time_shifts'::regclass);
--> statement-breakpoint
CREATE TABLE "time_clock_events" (
	"tenant_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"shift_id" uuid,
	"kind" text NOT NULL,
	"source" text NOT NULL,
	"device_id" uuid,
	"location_id" uuid,
	"lat" double precision,
	"lng" double precision,
	"accuracy_m" integer,
	"distance_m" integer,
	"happened_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text NOT NULL,
	"message" text,
	CONSTRAINT "time_clock_events_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "time_clock_events_kind" CHECK ("time_clock_events"."kind" in ('enter','exit','switch_on','switch_off')),
	CONSTRAINT "time_clock_events_source" CHECK ("time_clock_events"."source" in ('app','web'))
);
--> statement-breakpoint
ALTER TABLE "time_clock_events" ADD CONSTRAINT "time_clock_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "time_clock_events_user_idx" ON "time_clock_events" USING btree ("tenant_id","user_id","happened_at");--> statement-breakpoint
CREATE INDEX "time_clock_events_shift_idx" ON "time_clock_events" USING btree ("tenant_id","shift_id");--> statement-breakpoint
SELECT app_enable_tenant_rls('time_clock_events'::regclass);
--> statement-breakpoint
CREATE TABLE "payroll_periods" (
	"tenant_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"approved_by_user_id" text,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"totals" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"exported_at" timestamp with time zone,
	"reopened_at" timestamp with time zone,
	"reopened_by_user_id" text,
	"reopen_reason" text,
	CONSTRAINT "payroll_periods_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "payroll_periods_order" CHECK ("payroll_periods"."ends_on" >= "payroll_periods"."starts_on")
);
--> statement-breakpoint
ALTER TABLE "payroll_periods" ADD CONSTRAINT "payroll_periods_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_periods_range" ON "payroll_periods" USING btree ("tenant_id","starts_on","ends_on") WHERE "payroll_periods"."reopened_at" is null;--> statement-breakpoint
SELECT app_enable_tenant_rls('payroll_periods'::regclass);
--> statement-breakpoint
CREATE TABLE "coach_devices" (
	"tenant_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"platform" text NOT NULL,
	"label" text,
	"app_version" text,
	"permission" text,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coach_devices_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "coach_devices_platform" CHECK ("coach_devices"."platform" in ('ios','android'))
);
--> statement-breakpoint
ALTER TABLE "coach_devices" ADD CONSTRAINT "coach_devices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coach_devices" ADD CONSTRAINT "coach_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coach_devices_token" ON "coach_devices" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "coach_devices_user_idx" ON "coach_devices" USING btree ("tenant_id","user_id");--> statement-breakpoint
SELECT app_enable_tenant_rls('coach_devices'::regclass);
--> statement-breakpoint
-- The phone app sends its token with no session: find the workspace and person it belongs to
-- (active device, active member with the coach portal, workspace not closed). Same pattern as app_order_by_token.
CREATE OR REPLACE FUNCTION app_coach_device_by_token(p_hash text)
RETURNS TABLE (tenant_id uuid, device_id uuid, user_id text, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.tenant_id, d.id, d.user_id, m.role FROM coach_devices d
  JOIN tenants t ON t.id = d.tenant_id
  JOIN memberships m ON m.tenant_id = d.tenant_id AND m.user_id = d.user_id AND m.status = 'active'
  WHERE d.token_hash = p_hash AND length(p_hash) = 64 AND d.revoked_at IS NULL AND t.status NOT IN ('closed', 'suspended')
  LIMIT 1
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_coach_device_by_token(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_coach_device_by_token(text) TO rental_app;
--> statement-breakpoint
CREATE TABLE "payroll_day_reviews" (
	"tenant_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"work_date" date NOT NULL,
	"decision" text NOT NULL,
	"note" text NOT NULL,
	"decided_by_user_id" text,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"superseded_at" timestamp with time zone,
	CONSTRAINT "payroll_day_reviews_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "payroll_day_reviews_decision" CHECK ("payroll_day_reviews"."decision" in ('pay','no_pay')),
	CONSTRAINT "payroll_day_reviews_note" CHECK (length(btrim("payroll_day_reviews"."note")) >= 3)
);
--> statement-breakpoint
ALTER TABLE "payroll_day_reviews" ADD CONSTRAINT "payroll_day_reviews_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_day_reviews" ADD CONSTRAINT "payroll_day_reviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_day_reviews_one" ON "payroll_day_reviews" USING btree ("tenant_id","user_id","work_date") WHERE "payroll_day_reviews"."superseded_at" is null;--> statement-breakpoint
SELECT app_enable_tenant_rls('payroll_day_reviews'::regclass);

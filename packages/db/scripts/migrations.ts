/**
 * The events database's migrations (docs/three-apps/plan.md §3.4, task S1-03).
 *
 * packages/db/migrations is the events product folder. Its 0000-0070 were written before the split and
 * also created the platform tables, so it is a legacy history: on a fresh events database it runs first,
 * and the platform baseline is checked against the result and recorded instead of run. New events
 * migrations continue in this folder from 0071; new platform migrations go in packages/platform-db.
 */
import { resolve } from 'node:path';
import type { ProductMigrations } from '@rental/platform-db';
import { repoRoot } from '@rental/platform-db/env';

export const eventsMigrations: ProductMigrations = {
  name: 'events',
  dir: resolve(repoRoot, 'packages/db/migrations'),
  // The journal drizzle's migrator wrote on every events database, kept so nothing re-runs.
  journal: 'drizzle.__drizzle_migrations',
  legacyThrough: '0070_quickbooks_full_sync',
  // Events-only objects on platform tables (packages/platform-db/LEGACY.md).
  legacyExtras: [
    'constraint:public.gateway_payments.gateway_payments_tenant_id_order_id_fkey',
    'constraint:public.issued_documents.issued_documents_tenant_id_order_id_fkey',
    'constraint:public.messages.messages_tenant_id_order_id_orders_tenant_id_id_fk',
    'policy:public.gateway_payments.gateway_payments_order_scope',
    'policy:public.issued_documents.issued_documents_order_scope',
    'policy:public.ledger_entries.ledger_entries_order_scope',
    'policy:public.messages.messages_order_scope',
  ],
};

/** Tables of the legacy history that belong to the platform (everything else in it is events or cars). */
export const PLATFORM_TABLES = [
  'accounts', 'activity_events', 'approvals', 'audit_log', 'auth_throttle', 'files', 'gateway_payments',
  'gateway_refunds', 'invitations', 'issued_documents', 'ledger_entries', 'locations', 'mail_accounts',
  'membership_locations', 'memberships', 'message_templates', 'messages', 'number_sequences', 'outbox_deliveries',
  'outbox_events', 'payment_accounts', 'platform_impersonations', 'released_slugs', 'rule_versions', 'sessions',
  'setting_values', 'sms_accounts', 'tenants', 'two_factors', 'users', 'verifications', 'webhook_events',
  'workspace_jobs',
];

/** Functions of the legacy history that belong to the platform (all overloads). */
export const PLATFORM_FUNCTIONS = [
  'app_active_impersonation', 'app_activity_member_ids', 'app_assert_platform_admin', 'app_current_tenant',
  'app_enable_tenant_rls', 'app_ensure_audit_partition', 'app_fill_currency', 'app_find_invitation',
  'app_is_platform_admin', 'app_issued_documents_immutable', 'app_ledger_balanced', 'app_location_visible',
  'app_log_activity', 'app_next_number', 'app_outbox_notify', 'app_payment_tenant', 'app_platform_activity',
  'app_platform_activity_issues', 'app_platform_activity_orgs', 'app_platform_activity_people', 'app_platform_audit',
  'app_platform_end_impersonation', 'app_platform_orgs', 'app_platform_start_impersonation', 'app_release_slug',
  'app_slug_taken', 'app_stripe_account_by_acct', 'app_stripe_account_by_token', 'app_tenant_id_by_slug',
  'app_throttle_clear', 'app_throttle_hit', 'app_throttle_prune', 'app_user_tenants', 'app_users_no_admin_from_app',
  'app_webhook_mark', 'app_webhook_record', 'app_webhook_release',
];

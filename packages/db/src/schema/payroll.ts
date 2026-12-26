import { sql } from 'drizzle-orm';
import {
  check, date, doublePrecision, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, boolean,
} from 'drizzle-orm/pg-core';
import { createdAt, id, locations, tenantId, tenants, updatedAt, users } from '@rental/platform-db/schema';

/**
 * Coach payroll (MGM, 22 Dec 2026). A pay rate per person, effective from a date: a raise never
 * changes pay already worked. Hourly, per event, per day worked, or a salary per pay period.
 * Rows are never changed or deleted: replacing or removing a rate ends it (who, when, why), so the
 * full history of every rate stays readable. Pay is worked out from the rows not ended.
 */
export const payrollPayRates = pgTable(
  'payroll_pay_rates',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    payType: text('pay_type').notNull(),
    rateCents: integer('rate_cents').notNull(),
    overtimeExempt: boolean('overtime_exempt').notNull().default(false),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    note: text('note'),
    createdByUserId: text('created_by_user_id'),
    createdAt: createdAt(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedByUserId: text('ended_by_user_id'),
    /** replaced (a new rate for the same date) or removed. */
    endReason: text('end_reason'),
    replacedById: uuid('replaced_by_id'),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex('payroll_pay_rates_one_per_day').on(t.tenantId, t.userId, t.effectiveFrom).where(sql`${t.endedAt} is null`),
    index('payroll_pay_rates_user_idx').on(t.tenantId, t.userId, t.createdAt),
    check('payroll_pay_rates_type', sql`${t.payType} in ('hourly','per_event','daily','salary')`),
    check('payroll_pay_rates_rate', sql`${t.rateCents} >= 0`),
    check('payroll_pay_rates_end', sql`(${t.endedAt} is null) = (${t.endReason} is null) and (${t.endReason} is null or ${t.endReason} in ('replaced','removed'))`),
  ],
);

/**
 * One stretch on the clock: opened by the warehouse geofence, the coach's switch or a manager, and
 * closed the same ways (or at the workspace's maximum shift length). `workDate` is the local date at
 * the warehouse when it opened; pay periods and overtime weeks go by it.
 */
export const timeShifts = pgTable(
  'time_shifts',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    locationId: uuid('location_id'),
    workDate: date('work_date', { mode: 'string' }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    startSource: text('start_source').notNull(),
    endSource: text('end_source'),
    startLat: doublePrecision('start_lat'),
    startLng: doublePrecision('start_lng'),
    startAccuracyM: integer('start_accuracy_m'),
    startDistanceM: integer('start_distance_m'),
    endLat: doublePrecision('end_lat'),
    endLng: doublePrecision('end_lng'),
    endAccuracyM: integer('end_accuracy_m'),
    endDistanceM: integer('end_distance_m'),
    /** Last time the coach came back into the warehouse zone during the shift. */
    returnedAt: timestamp('returned_at', { withTimezone: true }),
    /** The coach had an event assigned that day. */
    scheduled: boolean('scheduled').notNull().default(true),
    /** unscheduled, clock_out_away, auto_closed, edited, added_by_manager. */
    flags: text('flags').array().notNull().default(sql`'{}'::text[]`),
    status: text('status').notNull().default('open'),
    note: text('note'),
    approvedByUserId: text('approved_by_user_id'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }).onDelete('set null'),
    check('time_shifts_status', sql`${t.status} in ('open','closed','approved')`),
    check('time_shifts_start_source', sql`${t.startSource} in ('geofence','switch','manager')`),
    check('time_shifts_end_source', sql`${t.endSource} is null or ${t.endSource} in ('geofence','switch','manager','auto_limit')`),
    check('time_shifts_open', sql`(${t.status} = 'open') = (${t.endedAt} is null)`),
    check('time_shifts_order', sql`${t.endedAt} is null or ${t.endedAt} >= ${t.startedAt}`),
    // One open shift per person.
    uniqueIndex('time_shifts_one_open').on(t.tenantId, t.userId).where(sql`${t.status} = 'open'`),
    index('time_shifts_user_date_idx').on(t.tenantId, t.userId, t.workDate),
    index('time_shifts_date_idx').on(t.tenantId, t.workDate),
  ],
);

/** Every clock signal as it arrived (geofence, switch), with what it did: the audit trail behind each shift. */
export const timeClockEvents = pgTable(
  'time_clock_events',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    userId: text('user_id').notNull(),
    shiftId: uuid('shift_id'),
    kind: text('kind').notNull(),
    source: text('source').notNull(),
    deviceId: uuid('device_id'),
    locationId: uuid('location_id'),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    accuracyM: integer('accuracy_m'),
    distanceM: integer('distance_m'),
    /** When it happened on the phone (an offline phone sends it later). */
    happenedAt: timestamp('happened_at', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    outcome: text('outcome').notNull(),
    message: text('message'),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    check('time_clock_events_kind', sql`${t.kind} in ('enter','exit','switch_on','switch_off')`),
    check('time_clock_events_source', sql`${t.source} in ('app','web')`),
    index('time_clock_events_user_idx').on(t.tenantId, t.userId, t.happenedAt),
    index('time_clock_events_shift_idx').on(t.tenantId, t.shiftId),
  ],
);

/**
 * An approval of a pay period: its shifts and the rates in force are locked until an owner or admin
 * reopens it. Reopening keeps the row (reopened_at, who, why), so every approval and the totals and
 * rates it was paid on stay on record; at most one approval of a period is in force.
 */
export const payrollPeriods = pgTable(
  'payroll_periods',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOn: date('ends_on', { mode: 'string' }).notNull(),
    approvedByUserId: text('approved_by_user_id'),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
    /** The pay at approval, per person, with the rates used (the summary export is this). */
    totals: jsonb('totals').notNull().default({}),
    exportedAt: timestamp('exported_at', { withTimezone: true }),
    reopenedAt: timestamp('reopened_at', { withTimezone: true }),
    reopenedByUserId: text('reopened_by_user_id'),
    reopenReason: text('reopen_reason'),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex('payroll_periods_range').on(t.tenantId, t.startsOn, t.endsOn).where(sql`${t.reopenedAt} is null`),
    check('payroll_periods_order', sql`${t.endsOn} >= ${t.startsOn}`),
  ],
);

/**
 * A phone paired with the coach app: it sends geofence events with this token while the app is
 * closed. Only the token's SHA-256 is stored; the coach or a manager can revoke it.
 */
export const coachDevices = pgTable(
  'coach_devices',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    platform: text('platform').notNull(),
    label: text('label'),
    appVersion: text('app_version'),
    /** What the phone reported about location access (always / foreground / denied). */
    permission: text('permission'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex('coach_devices_token').on(t.tokenHash),
    check('coach_devices_platform', sql`${t.platform} in ('ios','android')`),
    index('coach_devices_user_idx').on(t.tenantId, t.userId),
  ],
);

/**
 * A manager's decision on a day-rate day shorter than the workspace minimum: pay the day or not,
 * always with a note. Changing a decision supersedes the row (kept), so every decision stays on record.
 */
export const payrollDayReviews = pgTable(
  'payroll_day_reviews',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    workDate: date('work_date', { mode: 'string' }).notNull(),
    decision: text('decision').notNull(),
    note: text('note').notNull(),
    decidedByUserId: text('decided_by_user_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex('payroll_day_reviews_one').on(t.tenantId, t.userId, t.workDate).where(sql`${t.supersededAt} is null`),
    check('payroll_day_reviews_decision', sql`${t.decision} in ('pay','no_pay')`),
    check('payroll_day_reviews_note', sql`length(btrim(${t.note})) >= 3`),
  ],
);

export type TimeShiftRow = typeof timeShifts.$inferSelect;
export type PayRateRow = typeof payrollPayRates.$inferSelect;
